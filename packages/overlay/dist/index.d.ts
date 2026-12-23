export interface ParaglideMountOptions {
  readonly projectId?: string;
  readonly repo?: string;
  readonly endpoint?: string;
  readonly mode?: 'dev' | 'staging' | 'prod' | string;
  readonly theme?: 'dark' | 'light';
  readonly privacy?: 'standard' | 'strict';
  readonly authToken?: string;
  readonly getAuthToken?: () => string | Promise<string>;
  readonly probeHealth?: boolean;
}

export interface ParaglideMountHandle {
  readonly element: ParaglideChannelElement | null;
  update(options: Partial<ParaglideMountOptions>): void;
  unmount(): void;
}

export declare class ParaglideChannelElement extends HTMLElement {
  readonly endpoint: string;
  readonly projectId: string;
  readonly repo: string;
  readonly authToken: string;
  readonly privacy: 'standard' | 'strict';
  readonly theme: 'dark' | 'light';
  readonly mode: string;
  getAuthToken?: () => string | Promise<string>;
}

export declare function mountParaglide(options?: ParaglideMountOptions): ParaglideMountHandle;
export declare function inspectElementAtPoint(
  clientX: number,
  clientY: number,
  ignoreHost?: Element | null,
): unknown;
