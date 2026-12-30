import { createHash } from 'node:crypto';
import { detectAndDecodeCsvBytes, detectDelimiter } from '@/lib/imports/encoding';
import { normalizeHeaderKey } from '@/lib/imports/piiGuard';
import {
  DANGEROUS_PROTO_KEYS,
  getConfiguredMaxRows,
  IMPORT_LIMITS,
  type ImportDelimiter,
  type ImportEncoding,
  ImportPayloadTooLargeError,
  ImportUnsupportedMediaTypeError,
  ImportValidationError,
} from '@/lib/imports/schemas';

const EXCEL_EXTENSIONS = new Set<string>(['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods']);

const EXCEL_MIME_TYPES = new Set<string>([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/vnd.ms-excel.sheet.binary.macroenabled.12',
  'application/vnd.oasis.opendocument.spreadsheet',
]);

const ALLOWED_CSV_MIME_TYPES = new Set<string>(['text/csv', 'text/plain', 'application/csv']);
const MAX_FILENAME_LENGTH = 255;
const INVALID_FILENAME_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/;

const EXCEL_NOT_ENABLED_MESSAGE =
  'Importação Excel (.xlsx) não está habilitada nesta versão. Exporte a planilha como CSV UTF-8.';

const BINARY_MAGIC_SIGNATURES: ReadonlyArray<{ bytes: readonly number[]; label: string }> = [
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: 'ZIP/OOXML' },
  { bytes: [0x50, 0x4b, 0x05, 0x06], label: 'ZIP' },
  { bytes: [0xd0, 0xcf, 0x11, 0xe0], label: 'OLE2' },
  { bytes: [0x25, 0x50, 0x44, 0x46], label: 'PDF' },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: 'ELF' },
  { bytes: [0xfe, 0xed, 0xfa, 0xce], label: 'Mach-O' },
  { bytes: [0xfe, 0xed, 0xfa, 0xcf], label: 'Mach-O' },
  { bytes: [0xce, 0xfa, 0xed, 0xfe], label: 'Mach-O' },
  { bytes: [0xcf, 0xfa, 0xed, 0xfe], label: 'Mach-O' },
  { bytes: [0x4d, 0x5a], label: 'PE/MZ' },
];

const MARKUP_PREFIXES = ['<!doctype', '<html', '<script', '<svg', '<?xml'];

function getFileExtension(filename: string): string {
  const normalized = filename.replace(/\\/g, '/');
  const slashIndex = normalized.lastIndexOf('/');
  const base = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  const dotIndex = base.lastIndexOf('.');
  if (dotIndex <= 0) {
    return '';
  }
  return base.slice(dotIndex).toLowerCase();
}

function startsWithBytes(data: Uint8Array, signature: readonly number[]): boolean {
  if (data.byteLength < signature.length) {
    return false;
  }
  for (let i = 0; i < signature.length; i += 1) {
    if (data[i] !== signature[i]) {
      return false;
    }
  }
  return true;
}

function decodeLeadingSnippet(data: Uint8Array): string {
  const slice = data.subarray(0, Math.min(data.byteLength, 512));
  try {
    if (slice.byteLength >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(slice.subarray(2));
    }
    if (slice.byteLength >= 2 && slice[0] === 0xfe && slice[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(slice.subarray(2));
    }
    if (slice.byteLength >= 3 && slice[0] === 0xef && slice[1] === 0xbb && slice[2] === 0xbf) {
      return new TextDecoder('utf-8').decode(slice.subarray(3));
    }
    return new TextDecoder('utf-8').decode(slice);
  } catch {
    return '';
  }
}

export function validateCsvFileSafety(
  data: Uint8Array,
  filename: string,
  contentType: string,
): void {
  if (data.byteLength > IMPORT_LIMITS.maxBytes) {
    throw new ImportPayloadTooLargeError(
      'payload_too_large',
      `O arquivo excede o limite máximo de ${IMPORT_LIMITS.maxBytes / (1024 * 1024)} MiB.`,
    );
  }

  if (
    filename.length === 0 ||
    filename.length > MAX_FILENAME_LENGTH ||
    INVALID_FILENAME_CONTROL_RE.test(filename)
  ) {
    throw new ImportUnsupportedMediaTypeError(
      'invalid_filename',
      'O nome do arquivo contém caracteres inválidos ou excede o tamanho permitido.',
    );
  }

  const ext = getFileExtension(filename);
  const baseMime = contentType.split(';')[0].trim().toLowerCase();

  if (EXCEL_EXTENSIONS.has(ext) || EXCEL_MIME_TYPES.has(baseMime)) {
    throw new ImportUnsupportedMediaTypeError('excel_not_enabled', EXCEL_NOT_ENABLED_MESSAGE);
  }

  if (baseMime === 'application/vnd.ms-excel' && ext !== '.csv') {
    throw new ImportUnsupportedMediaTypeError('excel_not_enabled', EXCEL_NOT_ENABLED_MESSAGE);
  }

  if (ext !== '.csv') {
    throw new ImportUnsupportedMediaTypeError(
      'unsupported_extension',
      'Apenas arquivos com extensão .csv são aceitos nesta versão.',
    );
  }

  if (baseMime.length > 0) {
    const allowedMime =
      ALLOWED_CSV_MIME_TYPES.has(baseMime) ||
      (baseMime === 'application/vnd.ms-excel' && ext === '.csv');
    if (!allowedMime) {
      throw new ImportUnsupportedMediaTypeError(
        'unsupported_media_type',
        'Tipo de mídia não suportado. Envie um arquivo CSV válido.',
      );
    }
  }

  for (const sig of BINARY_MAGIC_SIGNATURES) {
    if (startsWithBytes(data, sig.bytes)) {
      throw new ImportUnsupportedMediaTypeError(
        'unsupported_magic_bytes',
        `Conteúdo binário (${sig.label}) rejeitado. Envie um arquivo CSV de texto.`,
      );
    }
  }

  const leading = decodeLeadingSnippet(data).replace(/^\uFEFF/, '').trimStart().toLowerCase();
  for (const prefix of MARKUP_PREFIXES) {
    if (leading.startsWith(prefix)) {
      throw new ImportUnsupportedMediaTypeError(
        'unsupported_markup',
        'Conteúdo HTML, XML ou SVG não é aceito como CSV.',
      );
    }
  }
}

export interface ParsedCsvResult {
  encoding: ImportEncoding;
  delimiter: ImportDelimiter;
  headers: string[];
  rows: Array<Record<string, string>>;
  file_sha256: string;
}

export interface ParseCsvOptions {
  filename?: string;
  contentType?: string;
  maxRows?: number;
  timeoutMs?: number;
}

function parseRfc4180Rows(
  text: string,
  delimiter: ImportDelimiter,
  maxDataRows: number,
  timeoutMs: number,
): string[][] {
  const deadline = Date.now() + timeoutMs;
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let justClosedQuote = false;
  let tick = 0;

  const checkTimeout = () => {
    if (Date.now() > deadline) {
      throw new ImportValidationError(
        'parse_timeout',
        'O tempo limite de leitura do arquivo CSV foi excedido.',
      );
    }
  };

  const pushField = () => {
    row.push(field);
    field = '';
    justClosedQuote = false;
    if (row.length > IMPORT_LIMITS.maxColumns) {
      throw new ImportValidationError(
        'too_many_columns',
        `O arquivo excede o limite de ${IMPORT_LIMITS.maxColumns} colunas.`,
      );
    }
  };

  const pushRow = () => {
    pushField();
    if (row.length === 1 && row[0] === '') {
      row = [];
      return;
    }
    records.push(row);
    row = [];
    // records[0] is the header row; remaining rows are data rows.
    const dataRowCount = records.length - 1;
    if (dataRowCount > maxDataRows) {
      throw new ImportPayloadTooLargeError(
        'too_many_rows',
        `O arquivo excede o limite máximo de ${maxDataRows} linhas de dados.`,
      );
    }
  };

  for (let i = 0; i < text.length; i += 1) {
    tick += 1;
    if (tick >= 1024) {
      tick = 0;
      checkTimeout();
    }

    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
          if (field.length > IMPORT_LIMITS.maxCellLength) {
            throw new ImportValidationError(
              'cell_too_long',
              `Uma célula excede o limite de ${IMPORT_LIMITS.maxCellLength} caracteres.`,
            );
          }
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        field += ch;
        if (field.length > IMPORT_LIMITS.maxCellLength) {
          throw new ImportValidationError(
            'cell_too_long',
            `Uma célula excede o limite de ${IMPORT_LIMITS.maxCellLength} caracteres.`,
          );
        }
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === delimiter) {
        pushField();
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') {
          i += 1;
        }
        checkTimeout();
        pushRow();
        continue;
      }
      throw new ImportValidationError(
        'malformed_csv',
        'CSV malformado: caractere inesperado após fechamento de aspas.',
      );
    }

    if (ch === '"') {
      if (field.length > 0) {
        throw new ImportValidationError(
          'malformed_csv',
          'CSV malformado: aspas inesperadas no meio de um campo não citado.',
        );
      }
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      pushField();
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      checkTimeout();
      pushRow();
      continue;
    }

    field += ch;
    if (field.length > IMPORT_LIMITS.maxCellLength) {
      throw new ImportValidationError(
        'cell_too_long',
        `Uma célula excede o limite de ${IMPORT_LIMITS.maxCellLength} caracteres.`,
      );
    }
  }

  checkTimeout();

  if (inQuotes) {
    throw new ImportValidationError(
      'malformed_csv',
      'CSV malformado: campo com aspas não foi fechado.',
    );
  }

  if (row.length > 0 || field.length > 0) {
    pushRow();
  }

  return records;
}

export function parseCsvBuffer(data: Uint8Array, options: ParseCsvOptions = {}): ParsedCsvResult {
  const filename = options.filename ?? '';
  const contentType = options.contentType ?? '';
  const maxRows = Math.min(
    Math.max(1, options.maxRows ?? getConfiguredMaxRows()),
    IMPORT_LIMITS.hardMaxRows,
  );
  const timeoutMs = Math.max(1, options.timeoutMs ?? IMPORT_LIMITS.parseTimeoutMs);

  validateCsvFileSafety(data, filename, contentType);

  const { encoding, text } = detectAndDecodeCsvBytes(data);
  const delimiter = detectDelimiter(text);
  const file_sha256 = createHash('sha256').update(data).digest('hex');

  const records = parseRfc4180Rows(text, delimiter, maxRows, timeoutMs);
  if (records.length === 0) {
    throw new ImportValidationError('empty_file', 'O arquivo CSV não possui cabeçalho.');
  }

  const rawHeaders = records[0];
  const headers: string[] = [];
  const seenNormalized = new Set<string>();

  for (const rawHeader of rawHeaders) {
    const trimmed = rawHeader.trim();
    if (!trimmed) {
      throw new ImportValidationError(
        'empty_header',
        'O arquivo CSV contém uma coluna de cabeçalho em branco.',
      );
    }

    const rawLower = trimmed.toLowerCase();
    const normalized = normalizeHeaderKey(trimmed);

    if (DANGEROUS_PROTO_KEYS.has(rawLower) || DANGEROUS_PROTO_KEYS.has(normalized)) {
      throw new ImportValidationError(
        'forbidden_header',
        'O arquivo CSV contém um nome de cabeçalho reservado ou proibido.',
      );
    }

    if (!normalized) {
      throw new ImportValidationError(
        'empty_header',
        'O arquivo CSV contém um cabeçalho sem caracteres válidos.',
      );
    }

    if (seenNormalized.has(normalized)) {
      throw new ImportValidationError(
        'duplicate_header',
        'O arquivo CSV contém cabeçalhos duplicados após normalização.',
      );
    }

    seenNormalized.add(normalized);
    headers.push(trimmed);
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length === 0) {
    throw new ImportValidationError(
      'empty_data_rows',
      'O arquivo CSV não possui linhas de dados após o cabeçalho.',
    );
  }

  const rows: Array<Record<string, string>> = [];
  for (const cells of dataRecords) {
    if (cells.length > headers.length) {
      throw new ImportValidationError(
        'column_count_mismatch',
        'Uma linha do CSV possui mais colunas do que o cabeçalho declarado.',
      );
    }

    const record: Record<string, string> = {};
    for (let col = 0; col < headers.length; col += 1) {
      const key = headers[col];
      if (DANGEROUS_PROTO_KEYS.has(key.toLowerCase())) {
        continue;
      }
      Object.defineProperty(record, key, {
        value: cells[col] ?? '',
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    rows.push(record);
  }

  return {
    encoding,
    delimiter,
    headers,
    rows,
    file_sha256,
  };
}
