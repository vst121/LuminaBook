import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { Observable } from 'rxjs';
import type { Annotation, AnnotationInput, Book } from './book.model';

@Injectable({ providedIn: 'root' })
export class BookApiService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api';

  getBooks(): Observable<Book[]> {
    return this.http.get<Book[]>(`${this.baseUrl}/books`);
  }

  uploadBook(file: File): Observable<Book> {
    const formData = new FormData();
    formData.append('file', file);
    return this.http.post<Book>(`${this.baseUrl}/books`, formData);
  }

  getPdfUrl(bookId: string): string {
    return `${this.baseUrl}/books/${bookId}/pdf`;
  }

  updateProgress(bookId: string, pageNumber: number): Observable<{ current_page: number }> {
    return this.http.put<{ current_page: number }>(`${this.baseUrl}/books/${bookId}/progress`, {
      page_number: pageNumber,
    });
  }

  getAnnotations(bookId: string, pageNumber: number): Observable<Annotation[]> {
    return this.http.get<Annotation[]>(`${this.baseUrl}/books/${bookId}/annotations`, {
      params: { page_number: pageNumber },
    });
  }

  addAnnotation(bookId: string, annotation: AnnotationInput): Observable<Annotation> {
    return this.http.post<Annotation>(`${this.baseUrl}/books/${bookId}/annotations`, annotation);
  }

  deleteAnnotation(annotationId: string): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/annotations/${annotationId}`);
  }
}
