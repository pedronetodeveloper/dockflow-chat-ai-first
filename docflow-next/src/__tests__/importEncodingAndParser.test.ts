import { describe, expect, it } from 'vitest';
import { detectAndDecodeCsvBytes, detectDelimiter } from '@/lib/imports/encoding';
import { parseCsvBuffer, validateCsvFileSafety } from '@/lib/imports/parser';
import {
  IMPORT_LIMITS,
  ImportPayloadTooLargeError,
  ImportUnsupportedMediaTypeError,
  ImportValidationError,
} from '@/lib/imports/schemas';

function encodeUtf16LeWithBom(text: string): Uint8Array {
  const buf = Buffer.alloc(2 + text.length * 2);
  buf[0] = 0xff;
  buf[1] = 0xfe;
  for (let i = 0; i < text.length; i += 1) {
    buf.writeUInt16LE(text.charCodeAt(i), 2 + i * 2);
  }
  return new Uint8Array(buf);
}

function encodeUtf16BeWithBom(text: string): Uint8Array {
  const buf = Buffer.alloc(2 + text.length * 2);
  buf[0] = 0xfe;
  buf[1] = 0xff;
  for (let i = 0; i < text.length; i += 1) {
    buf.writeUInt16BE(text.charCodeAt(i), 2 + i * 2);
  }
  return new Uint8Array(buf);
}

function encodeLatin1(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'latin1'));
}

describe('import encoding detection and RFC 4180 CSV parser', () => {
  it('decodes all 5 supported encodings including Portuguese accented bytes', () => {
    const sample = 'id,nome,local,nivel,nota\nEXT_1,João,São Paulo,Júnior,Avaliação Sênior\n';

    // 1. UTF-8 with BOM
    const utf8BomBytes = new Uint8Array(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(sample, 'utf8')]),
    );
    const decodedUtf8Bom = detectAndDecodeCsvBytes(utf8BomBytes);
    expect(decodedUtf8Bom.encoding).toBe('utf-8-bom');
    expect(decodedUtf8Bom.text).toBe(sample);
    expect(decodedUtf8Bom.text.startsWith('\uFEFF')).toBe(false);

    // 2. UTF-8 without BOM
    const utf8Bytes = new Uint8Array(Buffer.from(sample, 'utf8'));
    const decodedUtf8 = detectAndDecodeCsvBytes(utf8Bytes);
    expect(decodedUtf8.encoding).toBe('utf-8');
    expect(decodedUtf8.text).toBe(sample);

    // 3. UTF-16LE with BOM
    const utf16LeBytes = encodeUtf16LeWithBom(sample);
    const decodedUtf16Le = detectAndDecodeCsvBytes(utf16LeBytes);
    expect(decodedUtf16Le.encoding).toBe('utf-16le');
    expect(decodedUtf16Le.text).toBe(sample);

    // 4. UTF-16BE with BOM
    const utf16BeBytes = encodeUtf16BeWithBom(sample);
    const decodedUtf16Be = detectAndDecodeCsvBytes(utf16BeBytes);
    expect(decodedUtf16Be.encoding).toBe('utf-16be');
    expect(decodedUtf16Be.text).toBe(sample);

    // 5. Windows-1252 fallback (latin1 shares byte values for these Portuguese chars)
    const win1252Bytes = encodeLatin1(sample);
    const decodedWin1252 = detectAndDecodeCsvBytes(win1252Bytes);
    expect(decodedWin1252.encoding).toBe('windows-1252');
    expect(decodedWin1252.text).toContain('São Paulo');
    expect(decodedWin1252.text).toContain('Júnior');
    expect(decodedWin1252.text).toContain('Sênior');
    expect(decodedWin1252.text).toContain('Avaliação');
  });

  it('detects comma, semicolon, and tab delimiters', () => {
    expect(detectDelimiter('id,nome,cargo\n1,MR.ROBOT,Backend\n2,Beto,Frontend')).toBe(',');
    expect(detectDelimiter('id;nome;cargo\n1;MR.ROBOT;Backend\n2;Beto;Frontend')).toBe(';');
    expect(detectDelimiter('id\tnome\tcargo\n1\tMR.ROBOT\tBackend\n2\tBeto\tFrontend')).toBe('\t');
  });

  it('parses RFC 4180 quoted fields, escaped quotes, embedded newlines, and trailing blank lines', () => {
    const csv = [
      'id,nome,resumo',
      'EXT_1,"Silva, MR.ROBOT","Engenheira ""Senior""\ncom foco em AWS\r\ne TypeScript"',
      'EXT_2,Bruno,"Experiência em dados, ML e RAG"',
      '',
      '',
    ].join('\r\n');

    const parsed = parseCsvBuffer(Buffer.from(csv, 'utf8'), {
      filename: 'talentos.csv',
      contentType: 'text/csv',
    });

    expect(parsed.encoding).toBe('utf-8');
    expect(parsed.delimiter).toBe(',');
    expect(parsed.headers).toEqual(['id', 'nome', 'resumo']);
    expect(parsed.file_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual({
      id: 'EXT_1',
      nome: 'Silva, MR.ROBOT',
      resumo: 'Engenheira "Senior"\ncom foco em AWS\r\ne TypeScript',
    });
    expect(parsed.rows[1]).toEqual({
      id: 'EXT_2',
      nome: 'Bruno',
      resumo: 'Experiência em dados, ML e RAG',
    });
  });

  it('parses valid semicolon and tab delimited files via parseCsvBuffer', () => {
    const semicolon = 'id;nome;senioridade\n1;MR.ROBOT;Sênior\n2;Caio;Pleno\n';
    const parsedSemi = parseCsvBuffer(encodeUtf16LeWithBom(semicolon), {
      filename: 'semi.csv',
      contentType: 'text/csv; charset=utf-16le',
    });
    expect(parsedSemi.encoding).toBe('utf-16le');
    expect(parsedSemi.delimiter).toBe(';');
    expect(parsedSemi.rows[0]?.nome).toBe('MR.ROBOT');

    const tsv = 'id\tnome\tsenioridade\n1\tMR.ROBOT\tStaff\n';
    const parsedTsv = parseCsvBuffer(Buffer.from(tsv, 'utf8'), {
      filename: 'tabs.csv',
      contentType: 'text/plain',
    });
    expect(parsedTsv.delimiter).toBe('\t');
    expect(parsedTsv.rows[0]?.senioridade).toBe('Staff');
  });

  it('enforces the 10 MiB max byte boundary', () => {
    const oversized = new Uint8Array(IMPORT_LIMITS.maxBytes + 1);
    oversized.fill(0x61);
    expect(() => validateCsvFileSafety(oversized, 'big.csv', 'text/csv')).toThrow(
      ImportPayloadTooLargeError,
    );
    try {
      validateCsvFileSafety(oversized, 'big.csv', 'text/csv');
    } catch (error) {
      expect(error).toBeInstanceOf(ImportPayloadTooLargeError);
      expect((error as ImportPayloadTooLargeError).statusCode).toBe(413);
    }

    const exactLimit = new Uint8Array(IMPORT_LIMITS.maxBytes);
    exactLimit.fill(0x61);
    expect(() => validateCsvFileSafety(exactLimit, 'exact.csv', 'text/csv')).not.toThrow();
  });

  it('explicitly rejects Excel extensions and MIME types with 415 excel_not_enabled', () => {
    const payload = new Uint8Array(Buffer.from('id,nome\n1,MR.ROBOT\n', 'utf8'));
    const blockedExtensions = ['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods'];
    for (const ext of blockedExtensions) {
      let caught: unknown;
      try {
        validateCsvFileSafety(payload, `planilha${ext}`, 'application/octet-stream');
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ImportUnsupportedMediaTypeError);
      expect((caught as ImportUnsupportedMediaTypeError).statusCode).toBe(415);
      expect((caught as ImportUnsupportedMediaTypeError).code).toBe('excel_not_enabled');
    }

    const blockedMimes = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel.sheet.macroenabled.12',
      'application/vnd.ms-excel.sheet.binary.macroenabled.12',
      'application/vnd.oasis.opendocument.spreadsheet',
    ];
    for (const mime of blockedMimes) {
      let caught: unknown;
      try {
        validateCsvFileSafety(payload, 'planilha.csv', mime);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ImportUnsupportedMediaTypeError);
      expect((caught as ImportUnsupportedMediaTypeError).statusCode).toBe(415);
      expect((caught as ImportUnsupportedMediaTypeError).code).toBe('excel_not_enabled');
    }
  });

  it('validates raw filename controls and length without truncating away .csv', () => {
    const payload = new Uint8Array(Buffer.from('id,nome\n1,MR.ROBOT\n', 'utf8'));
    const maxLengthFilename = `${'a'.repeat(251)}.csv`;
    expect(maxLengthFilename).toHaveLength(255);
    expect(() =>
      validateCsvFileSafety(payload, maxLengthFilename, 'text/csv'),
    ).not.toThrow();

    const tooLongFilename = `${'a'.repeat(252)}.csv`;
    expect(tooLongFilename).toHaveLength(256);
    expect(() =>
      validateCsvFileSafety(payload, tooLongFilename, 'text/csv'),
    ).toThrow(ImportUnsupportedMediaTypeError);

    for (const control of ['\0', '\t', '\n', '\r', '\u001f', '\u007f']) {
      expect(() =>
        validateCsvFileSafety(payload, `unsafe${control}.csv`, 'text/csv'),
      ).toThrow(ImportUnsupportedMediaTypeError);
    }
  });

  it('rejects spoofed binary magic bytes, markup payloads, null bytes, and null filename bytes', () => {
    const samples: Array<{ name: string; bytes: Uint8Array }> = [
      { name: 'ZIP', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]) },
      { name: 'OLE2', bytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]) },
      { name: 'PDF', bytes: new Uint8Array(Buffer.from('%PDF-1.7\nhello', 'ascii')) },
      { name: 'ELF', bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]) },
      { name: 'PE/MZ', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]) },
      { name: 'HTML', bytes: new Uint8Array(Buffer.from('<html><body>hi</body></html>', 'utf8')) },
      { name: 'SCRIPT', bytes: new Uint8Array(Buffer.from('  <script>alert(1)</script>', 'utf8')) },
    ];

    for (const sample of samples) {
      let caught: unknown;
      try {
        parseCsvBuffer(sample.bytes, { filename: 'spoof.csv', contentType: 'text/csv' });
      } catch (err) {
        caught = err;
      }
      expect(caught, `${sample.name} should be rejected`).toBeInstanceOf(
        ImportUnsupportedMediaTypeError,
      );
      expect((caught as ImportUnsupportedMediaTypeError).statusCode).toBe(415);
    }

    // Null byte inside non-UTF-16 content
    const withNull = new Uint8Array(Buffer.from('id,nome\n1,A\0na\n', 'utf8'));
    expect(() => detectAndDecodeCsvBytes(withNull)).toThrow(ImportUnsupportedMediaTypeError);

    // Null byte inside filename
    const cleanCsv = new Uint8Array(Buffer.from('id,nome\n1,MR.ROBOT\n', 'utf8'));
    expect(() =>
      validateCsvFileSafety(cleanCsv, 'evil\0.csv', 'text/csv'),
    ).toThrow(ImportUnsupportedMediaTypeError);
  });

  it('enforces row, column, and cell length limits', () => {
    const manyRows = ['id,nome', '1,A', '2,B', '3,C'].join('\n');
    expect(() =>
      parseCsvBuffer(Buffer.from(manyRows, 'utf8'), { filename: 'rows.csv', maxRows: 2 }),
    ).toThrow(ImportPayloadTooLargeError);

    const tooManyColsHeader = Array.from(
      { length: IMPORT_LIMITS.maxColumns + 1 },
      (_, idx) => `col_${idx}`,
    ).join(',');
    const tooManyColsRow = Array.from(
      { length: IMPORT_LIMITS.maxColumns + 1 },
      () => 'x',
    ).join(',');
    expect(() =>
      parseCsvBuffer(Buffer.from(`${tooManyColsHeader}\n${tooManyColsRow}`, 'utf8'), {
        filename: 'cols.csv',
      }),
    ).toThrow(ImportValidationError);

    const longCell = 'a'.repeat(IMPORT_LIMITS.maxCellLength + 1);
    expect(() =>
      parseCsvBuffer(Buffer.from(`id,resumo\n1,${longCell}`, 'utf8'), {
        filename: 'cell.csv',
      }),
    ).toThrow(ImportValidationError);
  });

  it('rejects empty files, header-only files, empty headers, duplicate headers, unclosed quotes, and proto keys', () => {
    expect(() =>
      parseCsvBuffer(new Uint8Array(0), { filename: 'empty.csv' }),
    ).toThrow(ImportValidationError);

    expect(() =>
      parseCsvBuffer(Buffer.from('   \r\n  ', 'utf8'), { filename: 'blank.csv' }),
    ).toThrow(ImportValidationError);

    expect(() =>
      parseCsvBuffer(Buffer.from('id,nome\n', 'utf8'), { filename: 'header-only.csv' }),
    ).toThrow(ImportValidationError);

    expect(() =>
      parseCsvBuffer(Buffer.from('id,,nome\n1,x,MR.ROBOT\n', 'utf8'), {
        filename: 'empty-header.csv',
      }),
    ).toThrow(ImportValidationError);

    expect(() =>
      parseCsvBuffer(Buffer.from('Nome,nome\nMR.ROBOT,Bia\n', 'utf8'), {
        filename: 'dup-header.csv',
      }),
    ).toThrow(ImportValidationError);

    expect(() =>
      parseCsvBuffer(Buffer.from('id,nome\n1,"sem fechar\n', 'utf8'), {
        filename: 'unclosed.csv',
      }),
    ).toThrow(ImportValidationError);

    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(() =>
        parseCsvBuffer(Buffer.from(`id,${key}\n1,bad\n`, 'utf8'), {
          filename: 'proto.csv',
        }),
      ).toThrow(ImportValidationError);
    }
  });
});
