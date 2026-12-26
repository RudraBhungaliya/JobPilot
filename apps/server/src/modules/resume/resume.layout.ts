/** A piece of text and where it stands on the page. `y` grows upwards, as in the PDF itself. */
export interface TextItem {
    text: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

interface Segment {
    text: string;
    x: number;
    end: number;
    y: number;
    height: number;
}

/** Items further apart than this many letter heights are separate columns of a line, such as a title and its dates. */
const COLUMN_GAP = 1.6;
const WORD_GAP = 0.15;
/** Lines of one column start close together; bullet points are indented a little. */
const INDENT = 32;

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Text on one baseline, split where there is a wide gap. */
function toSegments(items: TextItem[]): Segment[] {
    const rows: TextItem[][] = [];
    for (const item of items.filter(({ text }) => text.trim()).sort((a, b) => b.y - a.y)) {
        const row = rows.at(-1);
        if (row && Math.abs(row[0]!.y - item.y) <= Math.min(row[0]!.height, item.height) * 0.4) row.push(item);
        else rows.push([item]);
    }
    return rows.flatMap((row) => {
        const segments: Segment[] = [];
        for (const item of row.sort((a, b) => a.x - b.x)) {
            const last = segments.at(-1);
            const gap = last ? item.x - last.end : Infinity;
            const size = Math.max(last?.height ?? 0, item.height);
            if (last && gap <= size * COLUMN_GAP) {
                last.text += (gap > size * WORD_GAP && !/\s$/.test(last.text) && !/^\s/.test(item.text) ? " " : "") + item.text;
                last.end = Math.max(last.end, item.x + item.width);
                last.height = size;
            } else {
                segments.push({ text: item.text, x: item.x, end: item.x + item.width, y: row[0]!.y, height: item.height });
            }
        }
        return segments;
    });
}

const onOneLine = (a: Segment, b: Segment) => Math.abs(a.y - b.y) <= 0.5;

/**
 * Where the right-hand column of a two-column page starts. Dates at the right
 * margin and tables also leave a gap, but they belong to the line they are on.
 */
function findRightColumn(segments: Segment[], pageWidth: number): number | null {
    const starts = [...new Set(segments.map(({ x }) => Math.round(x)))].filter((x) => x > pageWidth * 0.22 && x < pageWidth * 0.8).sort((a, b) => a - b);
    let best: { x: number; score: number } | null = null;
    for (const x of starts) {
        const right = segments.filter((segment) => segment.x >= x - 2);
        const left = segments.filter((segment) => segment.end <= x - 2);
        const crossing = segments.length - right.length - left.length;
        const aligned = right.filter((segment) => segment.x <= x + INDENT);
        if (left.length < 6 || aligned.length < 8 || crossing > segments.length * 0.12) continue;
        if (aligned.length < right.length * 0.55 || aligned.filter((segment) => segment.x <= x + 2).length < 4) continue;
        const shared = left.filter((segment) => right.some((other) => onOneLine(segment, other))).length;
        // Labels or dates in front of nearly every line: a table that is read line by line.
        if (shared > left.length * 0.8 && left.length < aligned.length * 0.8) continue;
        const score = aligned.length - crossing * 2;
        if (!best || score > best.score) best = { x, score };
    }
    return best?.x ?? null;
}

function toLines(segments: Segment[]): string[] {
    const lines: Segment[][] = [];
    for (const segment of [...segments].sort((a, b) => b.y - a.y || a.x - b.x)) {
        const line = lines.at(-1);
        if (line && onOneLine(line[0]!, segment)) line.push(segment);
        else lines.push([segment]);
    }
    return lines.map((line) => line.map(({ text }) => text.replace(/\s+/g, " ").trim()).join("\t"));
}

/** The largest text at the top of the first page, which is the candidate's name. */
function findName(segments: Segment[], pageHeight: number): Segment[] {
    const largest = Math.max(...segments.map(({ height }) => height));
    if (largest < median(segments.map(({ height }) => height)) * 1.3) return [];
    const name = segments.filter(({ height, y }) => height >= largest * 0.97 && y > pageHeight * 0.6);
    const text = name.map((segment) => segment.text).join(" ");
    return name.length <= 3 && text.length <= 45 && !/\d|@/.test(text) ? name : [];
}

/** The text of a page in the order a person reads it, with a tab where a line has a wide gap. */
export function readPage(items: TextItem[], page: { width: number; height: number; isFirst: boolean }): string[] {
    let segments = toSegments(items);
    if (segments.length === 0) return [];
    const name = page.isFirst ? findName(segments, page.height) : [];
    segments = segments.filter((segment) => !name.includes(segment));
    const heading = name.length > 0 ? [name.map(({ text }) => text.trim()).join(" ").replace(/\s+/g, " ")] : [];

    const x = findRightColumn(segments, page.width);
    if (x === null) return [...heading, ...toLines(segments)];

    // A line across both columns, such as a header, ends the columns above it.
    const lines = [...heading];
    let band: Segment[] = [];
    const flush = () => {
        lines.push(...toLines(band.filter((segment) => segment.x < x - 2)), ...toLines(band.filter((segment) => segment.x >= x - 2)));
        band = [];
    };
    for (const segment of segments.sort((a, b) => b.y - a.y)) {
        if (segment.x < x - 2 && segment.end > x - 2) {
            flush();
            lines.push(...toLines([segment]));
        } else {
            band.push(segment);
        }
    }
    flush();
    return lines;
}

/** "E X P E R I E N C E" is one word whose letters are spread out. */
export function joinSpacedLetters(line: string): string {
    return line.split("\t").map((part) => {
        const letters = part.trim().split(/\s+/);
        if (letters.length < 4 || letters.filter((letter) => [...letter].length === 1 && /[\p{L}&'’]/u.test(letter)).length < letters.length * 0.9) return part;
        return part.trim().split(/\s{2,}|\u00a0+/).map((word) => word.replace(/\s/g, "")).join(" ");
    }).join("\t");
}
