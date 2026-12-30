import { extractText } from 'unpdf';

export class PdfNoTextLayerError extends Error {
  readonly code = 'pdf_no_text_layer';

  constructor(message = 'PDF não possui camada de texto legível.') {
    super(message);
    this.name = 'PdfNoTextLayerError';
  }
}

const TJ_RE = /\((?:\\.|[^\\)])*\)\s*Tj/g;

function extractRawPdfTjText(data: Buffer | Uint8Array): string {
  const decoded = Buffer.from(data).toString('latin1');
  const chunks: string[] = [];
  for (const match of decoded.matchAll(TJ_RE)) {
    let inner = match[0].replace(/Tj\s*$/, '').trim();
    if (inner.startsWith('(') && inner.endsWith(')')) {
      inner = inner.slice(1, -1);
    }
    inner = inner.replace(/\\\(/g, '(').replace(/\\\)/g, ')').replace(/\\\\/g, '\\');
    if (inner.trim()) {
      chunks.push(inner);
    }
  }
  return chunks.join('\n').trim();
}

export async function extractPdfText(data: Buffer | Uint8Array): Promise<string> {
  if (!data || data.byteLength === 0) {
    throw new PdfNoTextLayerError();
  }

  try {
    const result = await extractText(new Uint8Array(data), { mergePages: true });
    const text = result.text.trim();
    if (text) {
      return text;
    }
  } catch {
    // Fallback to raw Tj stream extraction for minimal synthetic PDFs
  }

  const fallbackText = extractRawPdfTjText(data);
  if (!fallbackText) {
    throw new PdfNoTextLayerError();
  }
  return fallbackText;
}

export function splitChunks(text: string, size = 800, overlap = 150): string[] {
  const cleaned = (text ?? '').trim();
  if (!cleaned) return [];
  const safeSize = Math.max(1, size);
  const safeOverlap = Math.max(0, Math.min(overlap, safeSize - 1));
  const out: string[] = [];
  let start = 0;

  while (start < cleaned.length) {
    const end = Math.min(cleaned.length, start + safeSize);
    out.push(cleaned.slice(start, end));
    if (end >= cleaned.length) break;
    start = end - safeOverlap;
  }

  return out;
}
