import { HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { Annotation, Book } from './book.model';
import { BookApiService } from './book-api.service';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly api = inject(BookApiService);
  private pdfDocument: PDFDocumentProxy | null = null;
  private renderTask: RenderTask | null = null;
  private renderVersion = 0;
  private openVersion = 0;
  private canvasElement: HTMLCanvasElement | null = null;

  @ViewChild('pdfCanvas')
  set pdfCanvas(element: ElementRef<HTMLCanvasElement> | undefined) {
    this.canvasElement = element?.nativeElement ?? null;
  }

  protected readonly books = signal<Book[]>([]);
  protected readonly activeBook = signal<Book | null>(null);
  protected readonly currentPage = signal(1);
  protected readonly totalPages = signal(0);
  protected readonly annotations = signal<Annotation[]>([]);
  protected readonly selectedTab = signal<'notes' | 'links'>('notes');
  protected readonly isLoading = signal(true);
  protected readonly isUploading = signal(false);
  protected readonly isSavingAnnotation = signal(false);
  protected readonly isLoadingPdf = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly searchQuery = signal('');
  protected noteText = '';
  protected linkText = '';
  protected linkUrl = '';

  protected readonly filteredBooks = computed(() => {
    const query = this.searchQuery().trim().toLowerCase();
    if (!query) return this.books();
    return this.books().filter(
      (book) =>
        book.title.toLowerCase().includes(query) ||
        book.original_filename.toLowerCase().includes(query),
    );
  });

  protected readonly totalLibraryPages = computed(() =>
    this.books().reduce((sum, book) => sum + book.total_pages, 0),
  );

  protected readonly booksInProgress = computed(
    () =>
      this.books().filter(
        (book) => book.current_page > 1 && book.current_page < book.total_pages,
      ).length,
  );

  protected readonly currentAnnotations = computed(() =>
    this.annotations().filter(
      (item) => item.type === (this.selectedTab() === 'notes' ? 'note' : 'link'),
    ),
  );
  protected readonly noteCount = computed(
    () => this.annotations().filter((item) => item.type === 'note').length,
  );
  protected readonly linkCount = computed(
    () => this.annotations().filter((item) => item.type === 'link').length,
  );

  constructor() {
    this.api.getBooks().subscribe({
      next: (books) => {
        this.books.set(books);
        this.isLoading.set(false);
      },
      error: (error: unknown) => {
        this.errorMessage.set(this.readError(error));
        this.isLoading.set(false);
      },
    });
  }

  protected progress(book: Book): number {
    return Math.min(100, Math.round((book.current_page / book.total_pages) * 100));
  }

  protected onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      this.errorMessage.set('Choose a PDF file to add to your library.');
      return;
    }

    this.isUploading.set(true);
    this.errorMessage.set('');
    this.api.uploadBook(file).subscribe({
      next: (book) => {
        this.books.update((books) => [book, ...books]);
        this.isUploading.set(false);
        void this.openBook(book);
      },
      error: (error: unknown) => {
        this.errorMessage.set(this.readError(error));
        this.isUploading.set(false);
      },
    });
  }

  protected async openBook(book: Book): Promise<void> {
    this.closePdfDocument();
    const openVersion = ++this.openVersion;
    this.activeBook.set(book);
    this.currentPage.set(book.current_page);
    this.totalPages.set(book.total_pages);
    this.annotations.set([]);
    this.errorMessage.set('');
    this.isLoadingPdf.set(true);
    this.loadAnnotations(book.id, book.current_page);

    try {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = '/assets/pdfjs/pdf.worker.min.mjs';
      const document = await pdfjs.getDocument(this.api.getPdfUrl(book.id)).promise;
      if (openVersion !== this.openVersion) {
        await document.destroy();
        return;
      }
      this.pdfDocument = document;
      this.totalPages.set(this.pdfDocument.numPages);
      this.currentPage.set(Math.min(book.current_page, this.pdfDocument.numPages));
      await this.renderCurrentPage();
      this.isLoadingPdf.set(false);
    } catch (error: unknown) {
      if (openVersion === this.openVersion) {
        this.errorMessage.set(this.readError(error, 'Could not open this PDF.'));
        this.isLoadingPdf.set(false);
      }
    }
  }

  protected closeReader(): void {
    this.closePdfDocument();
    this.isLoadingPdf.set(false);
    this.activeBook.set(null);
    this.canvasElement = null;
    this.annotations.set([]);
    this.errorMessage.set('');
  }

  protected async goToPage(pageNumber: number): Promise<void> {
    const book = this.activeBook();
    const page = Math.max(1, Math.min(this.totalPages(), Math.trunc(pageNumber)));
    if (!book || !Number.isFinite(page) || page === this.currentPage()) return;

    this.currentPage.set(page);
    this.loadAnnotations(book.id, page);
    this.api.updateProgress(book.id, page).subscribe({
      next: () => {
        this.books.update((books) =>
          books.map((item) => (item.id === book.id ? { ...item, current_page: page } : item)),
        );
      },
      error: (error: unknown) => this.errorMessage.set(this.readError(error)),
    });

    try {
      await this.renderCurrentPage();
    } catch (error: unknown) {
      this.errorMessage.set(this.readError(error, 'Could not render this page.'));
    }
  }

  protected async onPageInput(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    await this.goToPage(Number(input.value));
    input.value = String(this.currentPage());
  }

  protected saveAnnotation(event: Event): void {
    event.preventDefault();
    const book = this.activeBook();
    const type = this.selectedTab() === 'notes' ? 'note' : 'link';
    const text = (type === 'note' ? this.noteText : this.linkText).trim();
    if (!book || !text) return;

    this.isSavingAnnotation.set(true);
    this.api
      .addAnnotation(book.id, {
        page_number: this.currentPage(),
        type,
        text,
        ...(type === 'link' ? { url: this.linkUrl.trim() } : {}),
      })
      .subscribe({
        next: (annotation) => {
          this.annotations.update((items) => [annotation, ...items]);
          this.noteText = '';
          this.linkText = '';
          this.linkUrl = '';
          this.isSavingAnnotation.set(false);
        },
        error: (error: unknown) => {
          this.errorMessage.set(this.readError(error));
          this.isSavingAnnotation.set(false);
        },
      });
  }

  protected deleteAnnotation(annotation: Annotation): void {
    this.api.deleteAnnotation(annotation.id).subscribe({
      next: () => this.annotations.update((items) => items.filter((item) => item.id !== annotation.id)),
      error: (error: unknown) => this.errorMessage.set(this.readError(error)),
    });
  }

  private loadAnnotations(bookId: string, pageNumber: number): void {
    this.api.getAnnotations(bookId, pageNumber).subscribe({
      next: (items) => {
        if (this.activeBook()?.id === bookId && this.currentPage() === pageNumber) {
          this.annotations.set(items);
        }
      },
      error: (error: unknown) => this.errorMessage.set(this.readError(error)),
    });
  }

  private async renderCurrentPage(): Promise<void> {
    if (!this.pdfDocument || !this.canvasElement) return;
    const version = ++this.renderVersion;
    this.renderTask?.cancel();
    const page = await this.pdfDocument.getPage(this.currentPage());
    if (version !== this.renderVersion || !this.canvasElement) return;

    const canvas = this.canvasElement;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Your browser could not create a PDF drawing surface.');
    const baseViewport = page.getViewport({ scale: 1 });
    const availableWidth = Math.max(300, (canvas.parentElement?.clientWidth ?? 900) - 48);
    const scale = Math.min(1.6, availableWidth / baseViewport.width);
    const viewport = page.getViewport({ scale });
    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.floor(viewport.width * pixelRatio);
    canvas.height = Math.floor(viewport.height * pixelRatio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

    const task = page.render({ canvasContext: context, viewport });
    this.renderTask = task;
    try {
      await task.promise;
    } catch (error: unknown) {
      if (version === this.renderVersion) throw error;
    }
  }

  private closePdfDocument(): void {
    this.openVersion += 1;
    this.renderVersion += 1;
    this.renderTask?.cancel();
    this.renderTask = null;
    if (this.pdfDocument) void this.pdfDocument.destroy();
    this.pdfDocument = null;
  }

  private readError(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
    if (error instanceof HttpErrorResponse) {
      const detail = error.error?.detail;
      return typeof detail === 'string' ? detail : error.message || fallback;
    }
    return error instanceof Error ? error.message : fallback;
  }
}
