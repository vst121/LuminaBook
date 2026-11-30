export interface Book {
  id: string;
  title: string;
  original_filename: string;
  total_pages: number;
  current_page: number;
  created_at: string;
}

export interface Annotation {
  id: string;
  book_id: string;
  page_number: number;
  type: 'note' | 'link';
  text: string;
  url: string | null;
  created_at: string;
}

export interface AnnotationInput {
  page_number: number;
  type: 'note' | 'link';
  text: string;
  url?: string;
}
