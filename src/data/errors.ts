import type { z } from 'zod';

export interface ValidationIssue {
  readonly path: string;
  readonly message: string;
  readonly code?: string;
}

function formatExpectedType(expected: string): string {
  const map: Record<string, string> = {
    string: 'text (string)',
    number: 'číslo (number)',
    boolean: 'logická hodnota (boolean)',
    array: 'pole (array)',
    object: 'objekt (object)',
    record: 'objekt (record)',
    tuple: 'uspořádaná dvojice/trojice',
    int: 'celé číslo',
    union: 'povolený formát hodnoty',
  };
  return map[expected] ?? expected;
}

function translateZodIssue(issue: z.core.$ZodIssue): ValidationIssue {
  const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
  const fieldName = issue.path.length > 0 ? String(issue.path[issue.path.length - 1]) : 'dokument';

  switch (issue.code) {
    case 'invalid_type': {
      const expected = String(issue.expected);
      const rawMessage = issue.message;
      if (rawMessage.includes('received undefined')) {
        return {
          path,
          code: issue.code,
          message: `Chybí povinné pole "${fieldName}" (očekáváno: ${formatExpectedType(expected)}).`,
        };
      }
      return {
        path,
        code: issue.code,
        message: `Špatný typ pole "${fieldName}": očekáváno ${formatExpectedType(expected)} (${rawMessage}).`,
      };
    }
    case 'invalid_value': {
      const values = issue.values.map((v) => JSON.stringify(v)).join(', ');
      return {
        path,
        code: issue.code,
        message: `Neplatná hodnota v poli "${fieldName}". Povolené hodnoty: ${values}.`,
      };
    }
    case 'too_small': {
      const min = String(issue.minimum);
      if (issue.origin === 'array') {
        return {
          path,
          code: issue.code,
          message: `Pole "${fieldName}" musí obsahovat alespoň ${min} položku/položek.`,
        };
      }
      if (issue.origin === 'string') {
        return {
          path,
          code: issue.code,
          message: `Textové pole "${fieldName}" musí mít délku alespoň ${min}.`,
        };
      }
      return {
        path,
        code: issue.code,
        message: `Hodnota pole "${fieldName}" je příliš malá (minimum: ${min}).`,
      };
    }
    case 'too_big': {
      const max = String(issue.maximum);
      return {
        path,
        code: issue.code,
        message: `Hodnota pole "${fieldName}" je příliš velká (maximum: ${max}).`,
      };
    }
    case 'invalid_union': {
      return {
        path,
        code: issue.code,
        message: `Pole "${fieldName}" neodpovídá žádnému povolenému tvaru.`,
      };
    }
    case 'invalid_format': {
      return {
        path,
        code: issue.code,
        message: `Pole "${fieldName}" nemá platný formát (${issue.message}).`,
      };
    }
    case 'custom':
    default: {
      return {
        path,
        code: issue.code,
        message: issue.message,
      };
    }
  }
}

export function formatZodIssues(error: z.ZodError): readonly ValidationIssue[] {
  return error.issues.map(translateZodIssue);
}

export function formatValidationErrors(issues: readonly ValidationIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n');
}
