/**
 * Základní Command Pattern pro parametrické operace CAD dokumentu s Undo/Redo historií.
 */

export interface ICommand<TState> {
  readonly label: string;
  execute(current: TState): TState;
  undo(current: TState): TState;
}

export interface HistoryMeta {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

export class CommandHistory<TState> {
  private readonly undoStack: Array<ICommand<TState>> = [];
  private readonly redoStack: Array<ICommand<TState>> = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 50) {
    this.maxDepth = maxDepth;
  }

  execute(command: ICommand<TState>, current: TState): TState {
    const next = command.execute(current);
    this.undoStack.push(command);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
    return next;
  }

  undo(current: TState): TState | null {
    const command = this.undoStack.pop();
    if (!command) {
      return null;
    }
    const previous = command.undo(current);
    this.redoStack.push(command);
    return previous;
  }

  redo(current: TState): TState | null {
    const command = this.redoStack.pop();
    if (!command) {
      return null;
    }
    const next = command.execute(current);
    this.undoStack.push(command);
    return next;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  getMeta(): HistoryMeta {
    const lastUndo = this.undoStack[this.undoStack.length - 1];
    const lastRedo = this.redoStack[this.redoStack.length - 1];
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: lastUndo ? lastUndo.label : null,
      redoLabel: lastRedo ? lastRedo.label : null,
      undoDepth: this.undoStack.length,
      redoDepth: this.redoStack.length,
    };
  }
}
