import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  Annotation,
  AnnotationInput,
  Book,
  BookSearchResult,
  ReadingBlueprint,
} from './book.model';

@Injectable({ providedIn: 'root' })
export class BookApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api';

  getBooks(): Observable<Book[]> {
    return this.http.get<Book[]>(`${this.baseUrl}/books`);
  }

  removeBook(bookId: string): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/books/${bookId}`);
  }

  uploadBook(file: File): Observable<Book> {
    const formData = new FormData();
    formData.append('file', file);
    return this.http.post<Book>(`${this.baseUrl}/books`, formData);
  }

  getBookFileUrl(bookId: string, fileType: Book['file_type']): string {
    const filePath = fileType === 'epub' ? 'content.epub' : 'file';
    return `${this.baseUrl}/books/${bookId}/${filePath}`;
  }

  updateProgress(
    bookId: string,
    progress: { page_number: number } | { progress_percent: number },
  ): Observable<{ current_page: number; progress_percent: number }> {
    return this.http.put<{ current_page: number; progress_percent: number }>(
      `${this.baseUrl}/books/${bookId}/progress`,
      progress,
    );
  }

  getAnnotations(bookId: string, pageNumber?: number): Observable<Annotation[]> {
    return this.http.get<Annotation[]>(`${this.baseUrl}/books/${bookId}/annotations`, {
      params: pageNumber === undefined ? {} : { page_number: pageNumber },
    });
  }

  addAnnotation(bookId: string, annotation: AnnotationInput): Observable<Annotation> {
    return this.http.post<Annotation>(`${this.baseUrl}/books/${bookId}/annotations`, annotation);
  }

  deleteAnnotation(annotationId: string): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/annotations/${annotationId}`);
  }

  getBlueprint(bookId: string): Observable<ReadingBlueprint | null> {
    return this.http.get<ReadingBlueprint | null>(`${this.baseUrl}/books/${bookId}/blueprint`);
  }

  generateBlueprint(bookId: string): Observable<ReadingBlueprint> {
    return this.http.post<ReadingBlueprint>(`${this.baseUrl}/books/${bookId}/blueprint`, {});
  }

  searchBook(bookId: string, query: string): Observable<BookSearchResult[]> {
    return this.http.get<BookSearchResult[]>(`${this.baseUrl}/books/${bookId}/search`, {
      params: { q: query },
    });
  }
}
