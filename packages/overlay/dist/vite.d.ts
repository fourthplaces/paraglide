import type { Plugin } from 'vite';

export interface ParaglideViteOptions {
  readonly cwd?: string;
  readonly port?: number;
  readonly db?: string;
  readonly binaryPath?: string;
  readonly token?: string;
  readonly runnerToken?: string;
  readonly agent?: string;
  readonly repo?: string;
  readonly githubRepo?: string;
  readonly syncGithub?: boolean;
}

export declare function paraglideVite(options?: ParaglideViteOptions): Plugin;
