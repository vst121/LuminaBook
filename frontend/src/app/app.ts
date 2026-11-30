import { HttpErrorResponse } from '@angular/common/http';
import { CommonModule } from '@angular/common';
import { Component, computed, ElementRef, inject, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import type { Book as EpubBook, Location as EpubLocation, Rendition } from 'epubjs';
import {
  Annotation,
  BlueprintAnchor,
  Book,
  BookSearchResult,
  ReadingBlueprint,
} from './book.model';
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
  private epubBook: EpubBook | null = null;
  private epubRendition: Rendition | null = null;
  private renderTask: RenderTask | null = null;
  private renderVersion = 0;
  private openVersion = 0;
  private canvasElement: HTMLCanvasElement | null = null;
  private epubReaderElement: HTMLDivElement | null = null;
  private progressSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingEpubProgress: { bookId: string; progressPercent: number } | null = null;

  @ViewChild('pdfCanvas')
  set pdfCanvas(element: ElementRef<HTMLCanvasElement> | undefined) {
    this.canvasElement = element?.nativeElement ?? null;
  }

  @ViewChild('epubReader')
  set epubReader(element: ElementRef<HTMLDivElement> | undefined) {
    this.epubReaderElement = element?.nativeElement ?? null;
  }

  protected readonly books = signal<Book[]>([]);
  protected readonly activeBook = signal<Book | null>(null);
  protected readonly currentPage = signal(1);
  protected readonly totalPages = signal(0);
  protected readonly currentLocation = signal(1);
  protected readonly totalLocations = signal(1);
  protected readonly currentChapter = signal(1);
  protected readonly readingPercent = signal(0);
  protected readonly currentEpubCfi = signal('');
  protected readonly annotations = signal<Annotation[]>([]);
  protected readonly blueprint = signal<ReadingBlueprint | null>(null);
  protected readonly isBlueprintExpanded = signal(false);
  protected readonly isLoadingBlueprint = signal(false);
  protected readonly isGeneratingBlueprint = signal(false);
  protected readonly searchResults = signal<BookSearchResult[]>([]);
  protected readonly isSearchingBook = signal(false);
  protected readonly hasSearchedBook = signal(false);
  protected readonly selectedTab = signal<'notes' | 'links' | 'search'>('notes');
  protected readonly isLoading = signal(true);
  protected readonly isUploading = signal(false);
  protected readonly deletingBookId = signal<string | null>(null);
  protected readonly isSavingAnnotation = signal(false);
  protected readonly isLoadingPdf = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly searchQuery = signal('');
  protected bookSearchQuery = '';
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
    this.books()
      .filter((book) => book.file_type === 'pdf')
      .reduce((sum, book) => sum + book.total_pages, 0),
  );

  protected readonly booksInProgress = computed(
    () =>
      this.books().filter(
        (book) => book.progress_percent > 0 && book.progress_percent < 100,
      ).length,
  );

  protected readonly currentAnnotations = computed(() => {
    const book = this.activeBook();
    const tab = this.selectedTab();
    if (tab === 'search') return [];
    const annotationType = tab === 'notes' ? 'note' : 'link';
    return this.annotations().filter((item) => {
      if (item.type !== annotationType) return false;
      if (book?.file_type !== 'epub') return item.page_number === this.currentPage();
      return item.page_number === this.currentLocation();
    });
  });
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
    return Math.min(100, Math.round(book.progress_percent));
  }

  protected onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!/\.(pdf|epub)$/i.test(file.name)) {
      this.errorMessage.set('Choose a PDF or EPUB file to add to your library.');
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

  protected removeBook(book: Book): void {
    if (this.deletingBookId()) return;
    const confirmed = window.confirm(
      `Remove "${book.title}" from your library? The original file on your computer will not be deleted. This also removes its saved progress, notes, links, and pre-reading guide.`,
    );
    if (!confirmed) return;

    this.deletingBookId.set(book.id);
    this.errorMessage.set('');
    this.api.removeBook(book.id).subscribe({
      next: () => {
        this.books.update((books) => books.filter((item) => item.id !== book.id));
        this.deletingBookId.set(null);
      },
      error: (error: unknown) => {
        this.errorMessage.set(this.readError(error));
        this.deletingBookId.set(null);
      },
    });
  }

  protected async openBook(book: Book): Promise<void> {
    this.closeBookContent();
    const openVersion = ++this.openVersion;
    this.activeBook.set(book);
    this.currentPage.set(book.current_page);
    this.totalPages.set(book.total_pages);
    this.currentLocation.set(1);
    this.totalLocations.set(1);
    this.currentChapter.set(1);
    this.currentEpubCfi.set('');
    this.readingPercent.set(book.progress_percent);
    this.annotations.set([]);
    this.searchResults.set([]);
    this.bookSearchQuery = '';
    this.isSearchingBook.set(false);
    this.hasSearchedBook.set(false);
    this.blueprint.set(null);
    this.isBlueprintExpanded.set(false);
    this.isLoadingBlueprint.set(false);
    this.isGeneratingBlueprint.set(false);
    this.errorMessage.set('');
    this.isLoadingPdf.set(true);
    this.loadBlueprint(book.id);
    if (book.file_type === 'epub') {
      this.loadBookAnnotations(book.id);
      await this.openEpub(book, openVersion);
      return;
    }
    this.loadAnnotations(book.id, book.current_page);

    try {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = '/assets/pdfjs/pdf.worker.min.mjs';
      const document = await pdfjs.getDocument(this.api.getBookFileUrl(book.id, book.file_type)).promise;
      if (openVersion !== this.openVersion) {
        await document.destroy();
        return;
      }
      this.pdfDocument = document;
      this.totalPages.set(this.pdfDocument.numPages);
      this.currentPage.set(Math.min(book.current_page, this.pdfDocument.numPages));
      await this.renderCurrentPage();
      this.readingPercent.set(book.progress_percent);
      this.isLoadingPdf.set(false);
    } catch (error: unknown) {
      if (openVersion === this.openVersion) {
        this.errorMessage.set(this.readError(error, 'Could not open this PDF.'));
        this.isLoadingPdf.set(false);
      }
    }
  }

  protected closeReader(): void {
    this.closeBookContent();
    this.isLoadingPdf.set(false);
    this.activeBook.set(null);
    this.canvasElement = null;
    this.annotations.set([]);
    this.searchResults.set([]);
    this.bookSearchQuery = '';
    this.isSearchingBook.set(false);
    this.hasSearchedBook.set(false);
    this.blueprint.set(null);
    this.isBlueprintExpanded.set(false);
    this.isLoadingBlueprint.set(false);
    this.isGeneratingBlueprint.set(false);
    this.errorMessage.set('');
  }

  protected toggleBlueprint(): void {
    this.isBlueprintExpanded.update((expanded) => !expanded);
  }

  protected generateBlueprint(): void {
    const book = this.activeBook();
    if (!book || this.isGeneratingBlueprint()) return;

    this.isGeneratingBlueprint.set(true);
    this.errorMessage.set('');
    this.api.generateBlueprint(book.id).subscribe({
      next: (blueprint) => {
        if (this.activeBook()?.id === book.id) {
          this.blueprint.set(blueprint);
          this.isGeneratingBlueprint.set(false);
        }
      },
      error: (error: unknown) => {
        if (this.activeBook()?.id === book.id) {
          this.errorMessage.set(this.readError(error));
          this.isGeneratingBlueprint.set(false);
        }
      },
    });
  }

  protected async goToBlueprintAnchor(anchor: BlueprintAnchor): Promise<void> {
    const book = this.activeBook();
    if (!book) return;
    if (book.file_type === 'pdf' && anchor.page_number !== undefined && anchor.page_number !== null) {
      await this.goToPage(anchor.page_number);
      return;
    }

    if (
      book.file_type === 'epub' &&
      anchor.chapter_number !== undefined &&
      anchor.chapter_number !== null &&
      this.epubBook &&
      this.epubRendition
    ) {
      try {
        const section = this.epubBook.spine.get(anchor.chapter_number - 1);
        if (!section?.href) throw new Error('The referenced EPUB chapter could not be found.');
        await this.epubRendition.display(section.href);
      } catch (error: unknown) {
        this.errorMessage.set(this.readError(error, 'Could not open the referenced chapter.'));
      }
    }
  }

  protected searchBook(event: Event): void {
    event.preventDefault();
    const book = this.activeBook();
    const query = this.bookSearchQuery.trim();
    if (!book || !query || this.isSearchingBook() || this.isLoadingPdf()) return;
    const openVersion = this.openVersion;

    this.isSearchingBook.set(true);
    this.hasSearchedBook.set(true);
    this.searchResults.set([]);
    this.errorMessage.set('');
    this.api.searchBook(book.id, query).subscribe({
      next: (results) => {
        if (this.activeBook()?.id === book.id && this.openVersion === openVersion) {
          this.searchResults.set(results);
          this.isSearchingBook.set(false);
        }
      },
      error: (error: unknown) => {
        if (this.activeBook()?.id === book.id && this.openVersion === openVersion) {
          this.errorMessage.set(this.readError(error));
          this.isSearchingBook.set(false);
        }
      },
    });
  }

  protected async goToSearchResult(result: BookSearchResult): Promise<void> {
    await this.goToBlueprintAnchor(result);
  }

  protected async goToPage(pageNumber: number): Promise<void> {
    const book = this.activeBook();
    const page = Math.max(1, Math.min(this.totalPages(), Math.trunc(pageNumber)));
    if (!book || book.file_type !== 'pdf' || !Number.isFinite(page) || page === this.currentPage()) return;

    this.currentPage.set(page);
    this.loadAnnotations(book.id, page);
    this.api.updateProgress(book.id, { page_number: page }).subscribe({
      next: (progress) => {
        this.readingPercent.set(progress.progress_percent);
        this.books.update((books) =>
          books.map((item) =>
            item.id === book.id
              ? { ...item, current_page: page, progress_percent: progress.progress_percent }
              : item,
          ),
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

  protected async moveEpub(direction: -1 | 1): Promise<void> {
    if (!this.epubRendition) return;
    try {
      if (direction < 0) await this.epubRendition.prev();
      else await this.epubRendition.next();
    } catch (error: unknown) {
      this.errorMessage.set(this.readError(error, 'Could not change EPUB location.'));
    }
  }

  protected saveAnnotation(event: Event): void {
    event.preventDefault();
    const book = this.activeBook();
    const type = this.selectedTab() === 'notes' ? 'note' : 'link';
    const text = (type === 'note' ? this.noteText : this.linkText).trim();
    if (!book || !text) return;

    this.isSavingAnnotation.set(true);
    const epub = book.file_type === 'epub';
    this.api
      .addAnnotation(book.id, {
        page_number: epub ? this.currentLocation() : this.currentPage(),
        ...(epub ? { location: this.currentEpubCfi() } : {}),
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

  private loadBookAnnotations(bookId: string): void {
    this.api.getAnnotations(bookId).subscribe({
      next: (items) => {
        if (this.activeBook()?.id === bookId) this.annotations.set(items);
      },
      error: (error: unknown) => this.errorMessage.set(this.readError(error)),
    });
  }

  private loadBlueprint(bookId: string): void {
    this.isLoadingBlueprint.set(true);
    this.api.getBlueprint(bookId).subscribe({
      next: (blueprint) => {
        if (this.activeBook()?.id === bookId) {
          this.blueprint.set(blueprint);
          this.isLoadingBlueprint.set(false);
        }
      },
      error: (error: unknown) => {
        if (this.activeBook()?.id === bookId) {
          this.errorMessage.set(this.readError(error));
          this.isLoadingBlueprint.set(false);
        }
      },
    });
  }

  private async openEpub(book: Book, openVersion: number): Promise<void> {
    try {
      const epubjs = await import('epubjs');
      const epubBook = epubjs.default(this.api.getBookFileUrl(book.id, book.file_type));
      this.epubBook = epubBook;
      await epubBook.ready;
      if (openVersion !== this.openVersion) {
        epubBook.destroy();
        return;
      }

      const readerElement = this.epubReaderElement;
      if (!readerElement) throw new Error('The EPUB reader could not be initialized.');
      const rendition = epubBook.renderTo(readerElement, {
        width: '100%',
        height: '100%',
        flow: 'paginated',
        spread: 'none',
      });
      this.epubRendition = rendition;
      rendition.themes.default({
        body: {
          'font-family': 'Georgia, "Times New Roman", serif !important',
          'font-size': '18px !important',
          'line-height': '1.8 !important',
          color: '#30332c !important',
          'background-color': '#fff !important',
        },
        p: { 'line-height': '1.8 !important' },
        h1: { 'font-family': 'Georgia, "Times New Roman", serif !important' },
        h2: { 'font-family': 'Georgia, "Times New Roman", serif !important' },
      });
      rendition.on('relocated', (location: EpubLocation) =>
        this.onEpubRelocated(book, location, openVersion),
      );
      await epubBook.locations.generate(1000);
      this.totalLocations.set(Math.max(1, epubBook.locations.length()));
      if (openVersion !== this.openVersion) {
        rendition.destroy();
        epubBook.destroy();
        return;
      }
      const startCfi = epubBook.locations.cfiFromPercentage(book.progress_percent / 100);
      await rendition.display(startCfi);
      if (openVersion === this.openVersion) this.isLoadingPdf.set(false);
    } catch (error: unknown) {
      if (openVersion === this.openVersion) {
        this.errorMessage.set(this.readError(error, 'Could not open this EPUB.'));
        this.isLoadingPdf.set(false);
      }
    }
  }

  private onEpubRelocated(book: Book, location: EpubLocation, openVersion: number): void {
    if (openVersion !== this.openVersion || location.start.location === undefined) return;
    const locationNumber = location.start.location + 1;
    const percent = Math.max(0, Math.min(100, location.start.percentage * 100));
    this.currentLocation.set(locationNumber);
    this.currentChapter.set(location.start.index + 1);
    this.currentEpubCfi.set(location.start.cfi);
    this.readingPercent.set(percent);

    this.pendingEpubProgress = { bookId: book.id, progressPercent: percent };
    if (this.progressSaveTimer !== null) clearTimeout(this.progressSaveTimer);
    this.progressSaveTimer = setTimeout(() => {
      this.persistPendingEpubProgress();
    }, 500);
  }

  private persistPendingEpubProgress(): void {
    const pending = this.pendingEpubProgress;
    this.pendingEpubProgress = null;
    this.progressSaveTimer = null;
    if (!pending) return;
    this.api
      .updateProgress(pending.bookId, { progress_percent: pending.progressPercent })
      .subscribe({
        next: (progress) => {
          if (this.activeBook()?.id === pending.bookId) {
            this.readingPercent.set(progress.progress_percent);
          }
          this.books.update((books) =>
            books.map((item) =>
              item.id === pending.bookId
                ? { ...item, progress_percent: progress.progress_percent }
                : item,
            ),
          );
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

  private closeBookContent(): void {
    this.openVersion += 1;
    this.renderVersion += 1;
    if (this.progressSaveTimer !== null) {
      clearTimeout(this.progressSaveTimer);
      this.persistPendingEpubProgress();
    }
    this.progressSaveTimer = null;
    this.renderTask?.cancel();
    this.renderTask = null;
    if (this.pdfDocument) void this.pdfDocument.destroy();
    this.pdfDocument = null;
    this.epubRendition?.destroy();
    this.epubRendition = null;
    this.epubBook?.destroy();
    this.epubBook = null;
  }

  private readError(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
    if (error instanceof HttpErrorResponse) {
      const detail = error.error?.detail;
      return typeof detail === 'string' ? detail : error.message || fallback;
    }
    return error instanceof Error ? error.message : fallback;
  }
}
