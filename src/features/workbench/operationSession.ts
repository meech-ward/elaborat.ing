/** What the workbench asks of each open file before leaving the project or signing out. */
export interface OperationState {
  dirty: boolean;
  pending: boolean;
  saving: boolean;
  reconciled: boolean;
  /** Shared live notes must finish before whole-file moves or replacements. */
  fileChangeBlocked?: string;
}

export interface OperationSession {
  state: () => OperationState;
  freeze: () => void;
  release: () => void;
  persistDraft?: () => Promise<void>;
  /** Resolves once no rendered edit is still finishing, so the text read next has it. */
  whenEditFinished?: () => Promise<void>;
}
