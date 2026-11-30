export interface Book {
  id: string;
  title: string;
  original_filename: string;
  file_type: 'pdf' | 'epub';
  total_pages: number;
  current_page: number;
  progress_percent: number;
  created_at: string;
}

export interface Annotation {
  id: string;
  book_id: string;
  page_number: number;
  location: string | null;
  type: 'note' | 'link';
  text: string;
  url: string | null;
  created_at: string;
}

export interface AnnotationInput {
  page_number: number;
  location?: string;
  type: 'note' | 'link';
  text: string;
  url?: string;
}

export interface BlueprintAnchor {
  page_number?: number | null;
  chapter_number?: number | null;
}

export interface BlueprintClaim {
  text: string;
  anchors: BlueprintAnchor[];
}

export interface BlueprintFocus {
  title: string;
  reason: string;
  anchors: BlueprintAnchor[];
}

export interface ReadingBlueprint {
  thesis: string;
  claims: BlueprintClaim[];
  questions: string[];
  slow_read: BlueprintFocus[];
  skim: BlueprintFocus[];
  updated_at: string;
}

export interface BookSearchResult {
  page_number: number | null;
  chapter_number: number | null;
  snippet: string;
}
