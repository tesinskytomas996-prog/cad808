import type { HistoryMeta, ICommand } from './commands';

/**
 * Transakční rollback engine pro Command Pattern.
 * Podporuje:
 * - Samostatné příkazy i atomické vícestupňové transakce (včetně vnořených savepointů).
 * - Automatický kompletní rollback v opačném pořadí při chybě nebo selhání validátoru.
 * - Plnou Undo/Redo historii na úrovni potvrzených transakcí i jednotlivých kroků.
 */

export interface TransactionExecutionReport<TState> {
  readonly ok: boolean;
  readonly rolledBack: boolean;
  readonly label: string;
  readonly executedStepCount: number;
  readonly state: TState;
  readonly error?: string;
}

interface TransactionFrame<TState> {
  readonly label: string;
  readonly startState: TState;
  readonly commands: Array<ICommand<TState>>;
}

class CompositeTransactionCommand<TState> implements ICommand<TState> {
  readonly label: string;
  private readonly commands: readonly ICommand<TState>[];

  constructor(label: string, commands: readonly ICommand<TState>[]) {
    this.label = label;
    this.commands = commands;
  }

  execute(current: TState): TState {
    let state = current;
    for (const cmd of this.commands) {
      state = cmd.execute(state);
    }
    return state;
  }

  undo(current: TState): TState {
    let state = current;
    for (let i = this.commands.length - 1; i >= 0; i -= 1) {
      state = this.commands[i]!.undo(state);
    }
    return state;
  }
}

export class TransactionalCommandEngine<TState> {
  private readonly undoStack: Array<ICommand<TState>> = [];
  private readonly redoStack: Array<ICommand<TState>> = [];
  private readonly txStack: Array<TransactionFrame<TState>> = [];
  private readonly maxDepth: number;
  private currentState: TState;

  constructor(initialState: TState, maxDepth = 100) {
    this.currentState = initialState;
    this.maxDepth = maxDepth;
  }

  getState(): TState {
    return this.currentState;
  }

  getActiveTransactionDepth(): number {
    return this.txStack.length;
  }

  getHistoryMeta(): HistoryMeta {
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

  /**
   * Spustí nový transakční rámec (savepoint). Podporuje i vnořené transakce.
   */
  beginTransaction(label: string): void {
    this.txStack.push({
      label,
      startState: this.currentState,
      commands: [],
    });
  }

  /**
   * Provede příkaz. Je-li aktivní transakce, přidá se do ní; jinak se rovnou zapíše do historie Undo.
   */
  execute(command: ICommand<TState>): TState {
    const nextState = command.execute(this.currentState);
    this.currentState = nextState;

    const active = this.txStack[this.txStack.length - 1];
    if (active) {
      active.commands.push(command);
    } else {
      this.pushUndo(command);
    }
    return this.currentState;
  }

  /**
   * Potvrdí aktivní transakci a zapíše ji jako jediný atomický krok do historie Undo.
   */
  commitTransaction(): boolean {
    const frame = this.txStack.pop();
    if (!frame) return false;
    if (frame.commands.length === 0) return true;

    const composite = new CompositeTransactionCommand(frame.label, frame.commands);
    const parent = this.txStack[this.txStack.length - 1];
    if (parent) {
      parent.commands.push(composite);
    } else {
      this.pushUndo(composite);
    }
    return true;
  }

  /**
   * Vrátí všechny kroky aktivní transakce v opačném pořadí a obnoví stav před jejím zahájením.
   */
  rollbackTransaction(): boolean {
    const frame = this.txStack.pop();
    if (!frame) return false;

    let rolled = this.currentState;
    for (let i = frame.commands.length - 1; i >= 0; i -= 1) {
      try {
        rolled = frame.commands[i]!.undo(rolled);
      } catch {
        // Fallback na výchozí uložený snímek transakce
        rolled = frame.startState;
        break;
      }
    }
    this.currentState = frame.startState;
    void rolled;
    return true;
  }

  /**
   * Provede skupinu kroků v atomické transakci s volitelným validátorem finálního stavu.
   * Při jakékoli chybě nebo selhání validace provede kompletní rollback.
   */
  runTransaction(
    label: string,
    body: (engine: TransactionalCommandEngine<TState>) => void,
    validate?: (candidateState: TState) => { readonly valid: boolean; readonly error?: string },
  ): TransactionExecutionReport<TState> {
    this.beginTransaction(label);
    try {
      body(this);
      if (validate) {
        const check = validate(this.currentState);
        if (!check.valid) {
          const stepCount = this.txStack[this.txStack.length - 1]?.commands.length ?? 0;
          this.rollbackTransaction();
          return {
            ok: false,
            rolledBack: true,
            label,
            executedStepCount: stepCount,
            state: this.currentState,
            error: check.error ?? 'Validace transakce selhala — změny vráceny.',
          };
        }
      }
      const stepCount = this.txStack[this.txStack.length - 1]?.commands.length ?? 0;
      this.commitTransaction();
      return {
        ok: true,
        rolledBack: false,
        label,
        executedStepCount: stepCount,
        state: this.currentState,
      };
    } catch (err) {
      const stepCount = this.txStack[this.txStack.length - 1]?.commands.length ?? 0;
      this.rollbackTransaction();
      return {
        ok: false,
        rolledBack: true,
        label,
        executedStepCount: stepCount,
        state: this.currentState,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  undo(): TState | null {
    if (this.txStack.length > 0) {
      this.rollbackTransaction();
      return this.currentState;
    }
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    this.currentState = cmd.undo(this.currentState);
    this.redoStack.push(cmd);
    return this.currentState;
  }

  redo(): TState | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    this.currentState = cmd.execute(this.currentState);
    this.undoStack.push(cmd);
    return this.currentState;
  }

  clearAll(): void {
    this.txStack.length = 0;
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  private pushUndo(command: ICommand<TState>): void {
    this.undoStack.push(command);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }
}
