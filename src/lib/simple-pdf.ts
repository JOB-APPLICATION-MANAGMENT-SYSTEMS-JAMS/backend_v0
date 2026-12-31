/**
 * A very small PDF writer: Times text, A4, word wrap and page breaks.
 * Enough for a cover letter or a plain résumé to attach to a form, without
 * shipping a browser or a PDF library to a serverless function.
 */

export interface PdfBlock {
  text: string;
  bold?: boolean;
  size?: number;
  /** space above, in points */
  gap?: number;
  bullet?: boolean;
}

const ROMAN = "250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541".split(" ").map(Number);
const BOLD = "250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520".split(" ").map(Number);

const WIN: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99 };

/** WinAnsi bytes; anything the font cannot draw loses its accent or is dropped. */
function encode(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.normalize("NFC").replace(/₦/g, "NGN ").replace(/\t/g, "    ")) {
    const c = ch.codePointAt(0)!;
    if (c >= 32 && c <= 126) out.push(c);
    else if (WIN[ch]) out.push(WIN[ch]);
    else if (c >= 0xa0 && c <= 0xff) out.push(c);
    else for (const b of ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "")) if (b.charCodeAt(0) >= 32 && b.charCodeAt(0) <= 126) out.push(b.charCodeAt(0));
  }
  return out;
}

const PAGE = { w: 595.28, h: 841.89, margin: 64 };

export function textPdf(title: string, blocks: PdfBlock[]): Buffer {
  const pages: string[][] = [[]];
  let y = PAGE.h - PAGE.margin;

  for (const b of blocks) {
    const size = b.size ?? 11.5;
    const lead = size * 1.35;
    const table = b.bold ? BOLD : ROMAN;
    const width = (bytes: number[]) => bytes.reduce((n, c) => n + (c >= 32 && c <= 126 ? table[c - 32] : 500), 0) * (size / 1000);
    const indent = b.bullet ? 14 : 0;
    const room = PAGE.w - PAGE.margin * 2 - indent;
    y -= b.gap ?? 0;

    for (const para of b.text.split("\n")) {
      const lines: string[] = [];
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (line && width(encode(next)) > room) {
          lines.push(line);
          line = word;
        } else line = next;
      }
      lines.push(line);
      lines.forEach((l, i) => {
        if (y - lead < PAGE.margin) {
          pages.push([]);
          y = PAGE.h - PAGE.margin;
        }
        y -= lead;
        const hex = (s: string) => Buffer.from(encode(s)).toString("hex");
        const at = (x: number, s: string) => pages[pages.length - 1].push(`BT /${b.bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td <${hex(s)}> Tj ET`);
        if (b.bullet && i === 0) at(PAGE.margin, "•");
        if (l) at(PAGE.margin + indent, l);
      });
    }
  }

  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ")}] >>`);
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Times-Bold /Encoding /WinAnsiEncoding >>");
  add(`<< /Title <${Buffer.from(encode(title)).toString("hex")}> /Producer (JAMS) >>`);
  pages.forEach((ops, i) => {
    const stream = ops.join("\n");
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`);
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
