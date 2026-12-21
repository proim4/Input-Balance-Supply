/**
 * Excel-like grid: range selection, keyboard navigation, in-cell editing, multi-cell copy/paste
 * (tab-separated, compatible with Excel), fill handle, Delete, undo/redo hooks, search (Ctrl+F),
 * frozen header rows + frozen columns, column resize, read-only formula cells and a formula bar.
 *
 * The grid is data-agnostic: the parent supplies getCell(row, col) and receives raw-text changes.
 */
import { type CSSProperties, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface SheetColumn {
  key: string;
  title: string;
  width: number;
  group?: string;
  groupStyle?: CSSProperties;
  headerStyle?: CSSProperties;
  frozen?: boolean;
  sortable?: boolean;
}

export interface SheetCell {
  /** raw value: what is copied and what the editor starts with */
  raw: string | number | null;
  display: string;
  editable: boolean;
  numeric?: boolean;
  formula?: string | null;
  style?: CSSProperties;
  className?: string;
  title?: string;
}

export interface CellChange {
  row: number;
  col: number;
  value: string | null;
}

interface Pos {
  r: number;
  c: number;
}
interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
const norm = (a: Pos, b: Pos): Range => ({
  r1: Math.min(a.r, b.r),
  c1: Math.min(a.c, b.c),
  r2: Math.max(a.r, b.r),
  c2: Math.max(a.c, b.c),
});

const ROW_H = 24;
const GROUP_H = 24;
const TITLE_H = 34;
const ROWHEAD_W = 40;

export interface SpreadsheetGridProps {
  columns: SheetColumn[];
  rowCount: number;
  getCell: (row: number, col: number) => SheetCell;
  /** changes whenever data changes, to re-render memoised rows */
  dataVersion: number;
  stickyRows?: number;
  rowLabel?: (row: number) => string;
  rowStyle?: (row: number) => CSSProperties | undefined;
  readOnly?: boolean;
  onChange: (changes: CellChange[]) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onSortColumn?: (colKey: string) => void;
  sortState?: { key: string; dir: 'asc' | 'desc' } | null;
  storageKey?: string;
  onBlockedEdit?: (reason: string) => void;
  onActiveCellChange?: (pos: { row: number; col: number }) => void;
  toolbarExtra?: ReactNode;
  height?: string;
}

export default function SpreadsheetGrid(props: SpreadsheetGridProps) {
  const { columns, rowCount, getCell, stickyRows = 0, readOnly, onChange } = props;
  const [widths, setWidths] = useState<number[]>(() => {
    const saved = props.storageKey ? localStorage.getItem(`grid-widths:${props.storageKey}`) : null;
    const parsed = saved ? (JSON.parse(saved) as Record<string, number>) : {};
    return columns.map((c) => parsed[c.key] ?? c.width);
  });
  useEffect(() => {
    setWidths((w) => (w.length === columns.length ? w : columns.map((c) => c.width)));
  }, [columns]);
  const [anchor, setAnchor] = useState<Pos>({ r: stickyRows, c: columns.findIndex((c) => !c.frozen) });
  const [focus, setFocus] = useState<Pos>(anchor);
  const [editing, setEditing] = useState<{ pos: Pos; value: string; mode: 'replace' | 'edit' } | null>(null);
  const [drag, setDrag] = useState<'select' | 'fill' | null>(null);
  const [fillTo, setFillTo] = useState<Pos | null>(null);
  const [search, setSearch] = useState<{ open: boolean; q: string; idx: number }>({ open: false, q: '', idx: 0 });
  const sinkRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLInputElement>(null);

  const sel = norm(anchor, focus);
  const frozenCount = columns.filter((c) => c.frozen).length;
  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = ROWHEAD_W;
    for (let i = 0; i < columns.length; i++) {
      out.push(x);
      x += widths[i] ?? columns[i].width;
    }
    return out;
  }, [columns, widths]);
  const totalWidth = ROWHEAD_W + widths.reduce((a, b) => a + b, 0);
  const headerH = GROUP_H + TITLE_H;

  const focusSink = useCallback(() => sinkRef.current?.focus({ preventScroll: true }), []);

  // ---------- scrolling the active cell into view (accounting for frozen panes)
  const scrollIntoView = useCallback(
    (p: Pos) => {
      const el = scrollRef.current;
      if (!el) return;
      const frozenW = frozenCount ? lefts[frozenCount - 1] + widths[frozenCount - 1] : ROWHEAD_W;
      const x = lefts[p.c];
      const w = widths[p.c];
      if (p.c >= frozenCount) {
        if (x < el.scrollLeft + frozenW) el.scrollLeft = x - frozenW;
        else if (x + w > el.scrollLeft + el.clientWidth) el.scrollLeft = x + w - el.clientWidth;
      }
      const stickyH = headerH + stickyRows * ROW_H;
      const y = headerH + p.r * ROW_H;
      if (p.r >= stickyRows) {
        if (y < el.scrollTop + stickyH) el.scrollTop = y - stickyH;
        else if (y + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW_H - el.clientHeight + 2;
      }
    },
    [frozenCount, lefts, widths, headerH, stickyRows],
  );

  const move = useCallback(
    (p: Pos, extend = false) => {
      const q = { r: Math.max(0, Math.min(rowCount - 1, p.r)), c: Math.max(0, Math.min(columns.length - 1, p.c)) };
      if (!extend) setAnchor(q);
      setFocus(q);
      scrollIntoView(q);
      props.onActiveCellChange?.({ row: extend ? anchor.r : q.r, col: extend ? anchor.c : q.c });
    },
    [rowCount, columns.length, scrollIntoView, props, anchor],
  );

  // ---------- editing
  const commitEdit = useCallback(
    (then?: Pos) => {
      if (!editing) return;
      const { pos, value } = editing;
      setEditing(null);
      const cell = getCell(pos.r, pos.c);
      const prev = cell.raw === null || cell.raw === undefined ? '' : String(cell.raw);
      if (value !== prev) onChange([{ row: pos.r, col: pos.c, value: value === '' ? null : value }]);
      if (then) move(then);
      focusSink();
    },
    [editing, getCell, onChange, move, focusSink],
  );

  const startEdit = useCallback(
    (p: Pos, initial: string | null, mode: 'replace' | 'edit') => {
      const cell = getCell(p.r, p.c);
      if (readOnly) return props.onBlockedEdit?.('ข้อมูลนี้อ่านอย่างเดียว (ไม่มีสิทธิ์ หรือรอบการกรอกปิดแล้ว)');
      if (!cell.editable) return props.onBlockedEdit?.(cell.formula ? 'เซลล์สูตร — แก้ไขไม่ได้' : 'เซลล์นี้แก้ไขไม่ได้');
      setEditing({ pos: p, value: initial ?? (cell.raw === null ? '' : String(cell.raw)), mode });
    },
    [getCell, readOnly, props],
  );

  useEffect(() => {
    if (editing && editorRef.current) {
      const el = editorRef.current;
      el.focus();
      const n = el.value.length;
      el.setSelectionRange(n, n);
    }
  }, [editing?.pos.r, editing?.pos.c, editing]);

  // ---------- range helpers
  const editableTargets = useCallback(
    (r: Range) => {
      const out: Pos[] = [];
      for (let i = r.r1; i <= r.r2; i++) for (let j = r.c1; j <= r.c2; j++) if (getCell(i, j).editable) out.push({ r: i, c: j });
      return out;
    },
    [getCell],
  );

  const clearSelection = useCallback(() => {
    if (readOnly) return props.onBlockedEdit?.('ข้อมูลนี้อ่านอย่างเดียว');
    const targets = editableTargets(sel).filter((p) => getCell(p.r, p.c).raw !== null && getCell(p.r, p.c).raw !== '');
    if (targets.length) onChange(targets.map((p) => ({ row: p.r, col: p.c, value: null })));
  }, [readOnly, editableTargets, sel, getCell, onChange, props]);

  const selectionTsv = useCallback(() => {
    const lines: string[] = [];
    for (let i = sel.r1; i <= sel.r2; i++) {
      const vals: string[] = [];
      for (let j = sel.c1; j <= sel.c2; j++) {
        const cell = getCell(i, j);
        vals.push(cell.raw === null || cell.raw === undefined ? '' : String(cell.raw));
      }
      lines.push(vals.join('\t'));
    }
    return lines.join('\r\n');
  }, [sel, getCell]);

  const paste = useCallback(
    (text: string) => {
      if (readOnly) return props.onBlockedEdit?.('ข้อมูลนี้อ่านอย่างเดียว');
      const rows = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
      if (!rows.length) return;
      const changes: CellChange[] = [];
      let skipped = 0;
      const single = rows.length === 1 && rows[0].length === 1;
      // one value pasted onto a multi-cell selection fills the selection (Excel behaviour)
      const r2 = single ? sel.r2 : sel.r1 + rows.length - 1;
      const c2 = single ? sel.c2 : sel.c1 + Math.max(...rows.map((r) => r.length)) - 1;
      for (let i = sel.r1; i <= Math.min(r2, rowCount - 1); i++) {
        for (let j = sel.c1; j <= Math.min(c2, columns.length - 1); j++) {
          const v = single ? rows[0][0] : rows[i - sel.r1]?.[j - sel.c1];
          if (v === undefined) continue;
          if (!getCell(i, j).editable) {
            skipped++;
            continue;
          }
          changes.push({ row: i, col: j, value: v.trim() === '' ? null : v });
        }
      }
      if (changes.length) onChange(changes);
      if (skipped) props.onBlockedEdit?.(`ข้ามเซลล์สูตร/อ่านอย่างเดียว ${skipped} เซลล์`);
      setFocus({ r: Math.min(r2, rowCount - 1), c: Math.min(c2, columns.length - 1) });
    },
    [readOnly, sel, rowCount, columns.length, getCell, onChange, props],
  );

  // ---------- fill handle
  const fillRange = useMemo(() => {
    if (drag !== 'fill' || !fillTo) return null;
    const dr = fillTo.r > sel.r2 ? fillTo.r - sel.r2 : fillTo.r < sel.r1 ? fillTo.r - sel.r1 : 0;
    const dc = fillTo.c > sel.c2 ? fillTo.c - sel.c2 : fillTo.c < sel.c1 ? fillTo.c - sel.c1 : 0;
    if (Math.abs(dr) >= Math.abs(dc) && dr !== 0)
      return dr > 0 ? { ...sel, r1: sel.r2 + 1, r2: fillTo.r } : { ...sel, r1: fillTo.r, r2: sel.r1 - 1 };
    if (dc !== 0) return dc > 0 ? { ...sel, c1: sel.c2 + 1, c2: fillTo.c } : { ...sel, c1: fillTo.c, c2: sel.c1 - 1 };
    return null;
  }, [drag, fillTo, sel]);

  const applyFill = useCallback(() => {
    if (!fillRange) return;
    const h = sel.r2 - sel.r1 + 1;
    const w = sel.c2 - sel.c1 + 1;
    const changes: CellChange[] = [];
    let skipped = 0;
    for (let i = fillRange.r1; i <= fillRange.r2; i++)
      for (let j = fillRange.c1; j <= fillRange.c2; j++) {
        const src = getCell(sel.r1 + (((i - sel.r1) % h) + h) % h, sel.c1 + (((j - sel.c1) % w) + w) % w);
        if (!getCell(i, j).editable) {
          skipped++;
          continue;
        }
        changes.push({ row: i, col: j, value: src.raw === null ? null : String(src.raw) });
      }
    if (changes.length) onChange(changes);
    if (skipped) props.onBlockedEdit?.(`ข้ามเซลล์สูตร/อ่านอย่างเดียว ${skipped} เซลล์`);
    setAnchor({ r: Math.min(sel.r1, fillRange.r1), c: Math.min(sel.c1, fillRange.c1) });
    setFocus({ r: Math.max(sel.r2, fillRange.r2), c: Math.max(sel.c2, fillRange.c2) });
  }, [fillRange, sel, getCell, onChange, props]);

  useEffect(() => {
    if (!drag) return;
    const up = () => {
      if (drag === 'fill') applyFill();
      setDrag(null);
      setFillTo(null);
    };
    window.addEventListener('mouseup', up);
    return () => window.removeEventListener('mouseup', up);
  }, [drag, applyFill]);

  // ---------- search
  const matches = useMemo(() => {
    if (!search.open || !search.q.trim()) return [] as Pos[];
    const q = search.q.trim().toLowerCase();
    const out: Pos[] = [];
    for (let i = 0; i < rowCount; i++)
      for (let j = 0; j < columns.length; j++) if (getCell(i, j).display.toLowerCase().includes(q)) out.push({ r: i, c: j });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.open, search.q, rowCount, columns.length, props.dataVersion]);
  const matchSet = useMemo(() => new Set(matches.map((m) => `${m.r}:${m.c}`)), [matches]);
  const gotoMatch = (idx: number) => {
    if (!matches.length) return;
    const i = ((idx % matches.length) + matches.length) % matches.length;
    setSearch((s) => ({ ...s, idx: i }));
    move(matches[i]);
  };

  // ---------- keyboard
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key;
    if (ctrl && (k === 'z' || k === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) props.onRedo?.();
      else props.onUndo?.();
      return;
    }
    if (ctrl && (k === 'y' || k === 'Y')) {
      e.preventDefault();
      props.onRedo?.();
      return;
    }
    if (ctrl && (k === 'f' || k === 'F')) {
      e.preventDefault();
      setSearch((s) => ({ ...s, open: true }));
      return;
    }
    if (ctrl && (k === 'a' || k === 'A')) {
      e.preventDefault();
      setAnchor({ r: 0, c: 0 });
      setFocus({ r: rowCount - 1, c: columns.length - 1 });
      return;
    }
    if (ctrl && (k === 'd' || k === 'D')) {
      // fill down from the first row of the selection
      e.preventDefault();
      if (readOnly) return;
      const changes: CellChange[] = [];
      for (let j = sel.c1; j <= sel.c2; j++) {
        const src = getCell(sel.r1, j);
        for (let i = sel.r1 + 1; i <= sel.r2; i++)
          if (getCell(i, j).editable) changes.push({ row: i, col: j, value: src.raw === null ? null : String(src.raw) });
      }
      if (changes.length) onChange(changes);
      return;
    }
    if (ctrl && (k === 'c' || k === 'C' || k === 'v' || k === 'V' || k === 'x' || k === 'X')) return; // handled by copy/paste events
    const step: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (step[k]) {
      e.preventDefault();
      const [dr, dc] = step[k];
      const from = e.shiftKey ? focus : anchor;
      let target = { r: from.r + dr, c: from.c + dc };
      if (ctrl) target = { r: dr ? (dr > 0 ? rowCount - 1 : 0) : from.r, c: dc ? (dc > 0 ? columns.length - 1 : 0) : from.c };
      move(target, e.shiftKey);
      return;
    }
    switch (k) {
      case 'Tab':
        e.preventDefault();
        move({ r: anchor.r, c: anchor.c + (e.shiftKey ? -1 : 1) });
        return;
      case 'Enter':
        e.preventDefault();
        move({ r: anchor.r + (e.shiftKey ? -1 : 1), c: anchor.c });
        return;
      case 'F2':
        e.preventDefault();
        startEdit(anchor, null, 'edit');
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        clearSelection();
        return;
      case 'Home':
        e.preventDefault();
        move({ r: ctrl ? 0 : anchor.r, c: 0 }, e.shiftKey);
        return;
      case 'End':
        e.preventDefault();
        move({ r: ctrl ? rowCount - 1 : anchor.r, c: columns.length - 1 }, e.shiftKey);
        return;
      case 'PageDown':
        e.preventDefault();
        move({ r: anchor.r + 20, c: anchor.c }, e.shiftKey);
        return;
      case 'PageUp':
        e.preventDefault();
        move({ r: anchor.r - 20, c: anchor.c }, e.shiftKey);
        return;
      case 'Escape':
        setSearch((s) => ({ ...s, open: false }));
        return;
    }
    if (!ctrl && !e.altKey && k.length === 1) {
      e.preventDefault();
      startEdit(anchor, k, 'replace');
    }
  };

  const onEditorKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!editing) return;
    const p = editing.pos;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit({ r: p.r + (e.shiftKey ? -1 : 1), c: p.c });
    } else if (e.key === 'Tab') {
      e.preventDefault();
      commitEdit({ r: p.r, c: p.c + (e.shiftKey ? -1 : 1) });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(null);
      focusSink();
    } else if (editing.mode === 'replace' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]!;
      commitEdit({ r: p.r + d[0], c: p.c + d[1] });
    }
  };

  // ---------- mouse
  // handlers passed to memoised rows read live state through refs so typing/selection does not
  // re-render every row
  const live = useRef({ editing, commitEdit, focus, readOnly, props });
  live.current = { editing, commitEdit, focus, readOnly, props };
  const onCellMouseDown = useCallback(
    (r: number, c: number, e: React.MouseEvent) => {
      const L = live.current;
      if (L.editing) L.commitEdit();
      if (e.button !== 0) return;
      e.preventDefault();
      if (e.shiftKey) setFocus({ r, c });
      else {
        setAnchor({ r, c });
        setFocus({ r, c });
        L.props.onActiveCellChange?.({ row: r, col: c });
      }
      setDrag('select');
      focusSink();
    },
    [focusSink],
  );
  const onCellEnter = useCallback(
    (r: number, c: number) => {
      if (drag === 'select') setFocus({ r, c });
      else if (drag === 'fill') setFillTo({ r, c });
    },
    [drag],
  );
  const startEditRef = useRef(startEdit);
  startEditRef.current = startEdit;
  const onCellDouble = useCallback((r: number, c: number) => startEditRef.current({ r, c }, null, 'edit'), []);
  const onFillStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (live.current.readOnly) return;
    setDrag('fill');
    setFillTo(live.current.focus);
  }, []);

  // ---------- column resize
  const startResize = (i: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = widths[i];
    const mv = (ev: MouseEvent) => setWidths((w) => w.map((x, j) => (j === i ? Math.max(36, w0 + ev.clientX - x0) : x)));
    const up = () => {
      window.removeEventListener('mousemove', mv);
      window.removeEventListener('mouseup', up);
      setWidths((w) => {
        if (props.storageKey)
          localStorage.setItem(`grid-widths:${props.storageKey}`, JSON.stringify(Object.fromEntries(columns.map((c, j) => [c.key, w[j]]))));
        return w;
      });
    };
    window.addEventListener('mousemove', mv);
    window.addEventListener('mouseup', up);
  };

  // ---------- header groups
  const groups = useMemo(() => {
    const out: { label: string; start: number; span: number; style?: CSSProperties }[] = [];
    columns.forEach((c, i) => {
      const last = out[out.length - 1];
      if (last && last.label === (c.group ?? '') && c.group) last.span++;
      else out.push({ label: c.group ?? '', start: i, span: 1, style: c.groupStyle });
    });
    return out;
  }, [columns]);

  const activeCell = getCell(anchor.r, anchor.c);
  const colStickyStyle = (i: number): CSSProperties | undefined =>
    columns[i].frozen ? { position: 'sticky', left: lefts[i], zIndex: 2 } : undefined;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* formula bar */}
      <div className="flex items-center gap-2 border-b border-slate-200 bg-white px-2 py-1 text-xs">
        <span className="w-24 shrink-0 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-slate-600">
          {columns[anchor.c]?.title.slice(0, 14)} {props.rowLabel?.(anchor.r) ?? anchor.r + 1}
        </span>
        <span className="text-slate-400 italic">fx</span>
        <span className={`flex-1 truncate rounded border border-slate-200 px-2 py-0.5 font-mono ${activeCell.formula ? 'text-brand-700' : 'text-slate-700'}`}>
          {activeCell.formula ? `=${activeCell.formula}` : activeCell.raw ?? ''}
        </span>
        {!activeCell.editable && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-500">{activeCell.formula ? 'สูตร (ล็อก)' : 'อ่านอย่างเดียว'}</span>}
        {props.toolbarExtra}
      </div>
      {search.open && (
        <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-2 py-1 text-xs">
          <span>ค้นหา</span>
          <input
            autoFocus
            className="input w-64 py-0.5"
            value={search.q}
            onChange={(e) => setSearch({ open: true, q: e.target.value, idx: 0 })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') gotoMatch(search.idx + (e.shiftKey ? -1 : 1));
              if (e.key === 'Escape') {
                setSearch((s) => ({ ...s, open: false }));
                focusSink();
              }
            }}
          />
          <span className="text-slate-600">{matches.length ? `${search.idx + 1}/${matches.length}` : 'ไม่พบ'}</span>
          <button className="btn-ghost px-1.5 py-0.5" onClick={() => gotoMatch(search.idx - 1)}>
            ▲
          </button>
          <button className="btn-ghost px-1.5 py-0.5" onClick={() => gotoMatch(search.idx + 1)}>
            ▼
          </button>
          <button className="btn-ghost px-1.5 py-0.5" onClick={() => setSearch({ open: false, q: '', idx: 0 })}>
            ✕
          </button>
        </div>
      )}
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto bg-white" style={{ height: props.height }} onMouseDown={() => focusSink()}>
        <textarea
          ref={sinkRef}
          className="pointer-events-none fixed top-0 left-0 h-px w-px opacity-0"
          onKeyDown={onKeyDown}
          onCopy={(e) => {
            e.preventDefault();
            e.clipboardData.setData('text/plain', selectionTsv());
          }}
          onCut={(e) => {
            e.preventDefault();
            e.clipboardData.setData('text/plain', selectionTsv());
            clearSelection();
          }}
          onPaste={(e) => {
            e.preventDefault();
            paste(e.clipboardData.getData('text/plain'));
          }}
          aria-label="spreadsheet keyboard input"
        />
        <table className="sheet" style={{ width: totalWidth }}>
          <colgroup>
            <col style={{ width: ROWHEAD_W }} />
            {columns.map((c, i) => (
              <col key={c.key} style={{ width: widths[i] }} />
            ))}
          </colgroup>
          <thead>
            <tr style={{ height: GROUP_H }}>
              <th className="bg-slate-100" style={{ position: 'sticky', left: 0, top: 0, zIndex: 6 }} />
              {groups.map((g) => {
                const frozen = columns[g.start].frozen;
                return (
                  <th
                    key={g.start}
                    colSpan={g.span}
                    className="text-center text-xs font-semibold"
                    style={{
                      position: 'sticky',
                      top: 0,
                      zIndex: frozen ? 6 : 4,
                      left: frozen ? lefts[g.start] : undefined,
                      background: g.label ? undefined : '#f8fafc',
                      ...g.style,
                    }}
                  >
                    {g.label}
                  </th>
                );
              })}
            </tr>
            <tr style={{ height: TITLE_H }}>
              <th className="bg-slate-100" style={{ position: 'sticky', left: 0, top: GROUP_H, zIndex: 6 }} />
              {columns.map((c, i) => (
                <th
                  key={c.key}
                  className="relative text-center text-[11px] leading-tight font-semibold whitespace-normal"
                  style={{
                    position: 'sticky',
                    top: GROUP_H,
                    zIndex: c.frozen ? 6 : 4,
                    left: c.frozen ? lefts[i] : undefined,
                    background: '#e7e6e6',
                    cursor: c.sortable ? 'pointer' : undefined,
                    ...c.headerStyle,
                  }}
                  onClick={() => c.sortable && props.onSortColumn?.(c.key)}
                  title={c.sortable ? 'คลิกเพื่อเรียงลำดับ' : undefined}
                >
                  {c.title}
                  {props.sortState?.key === c.key && <span className="ml-0.5">{props.sortState.dir === 'asc' ? '▲' : '▼'}</span>}
                  <span className="col-resizer" onMouseDown={(e) => startResize(i, e)} onClick={(e) => e.stopPropagation()} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rowCount }, (_, r) => {
              const inSel = r >= sel.r1 && r <= sel.r2;
              const inFill = fillRange && r >= fillRange.r1 && r <= fillRange.r2;
              return (
                <GridRow
                  key={r}
                  r={r}
                  columns={columns}
                  getCell={getCell}
                  dataVersion={props.dataVersion}
                  sel={inSel ? `${sel.c1}-${sel.c2}` : ''}
                  fill={inFill ? `${fillRange!.c1}-${fillRange!.c2}` : ''}
                  active={anchor.r === r ? anchor.c : -1}
                  handleCol={r === sel.r2 && !readOnly ? sel.c2 : -1}
                  matchKey={matchSet.size ? [...matchSet].filter((k) => k.startsWith(`${r}:`)).join(',') : ''}
                  editing={editing && editing.pos.r === r ? editing : null}
                  editorRef={editorRef}
                  setEditValue={(v) => setEditing((s) => (s ? { ...s, value: v } : s))}
                  onEditorKey={onEditorKey}
                  onEditorBlur={() => commitEdit()}
                  label={props.rowLabel?.(r) ?? String(r + 1)}
                  rowStyle={props.rowStyle?.(r)}
                  sticky={r < stickyRows ? headerH + r * ROW_H : null}
                  colStickyStyle={colStickyStyle}
                  onMouseDown={onCellMouseDown}
                  onEnter={onCellEnter}
                  onDouble={onCellDouble}
                  onFillStart={onFillStart}
                  widthsKey={widths.join(',')}
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface RowProps {
  r: number;
  columns: SheetColumn[];
  getCell: (r: number, c: number) => SheetCell;
  dataVersion: number;
  sel: string;
  fill: string;
  active: number;
  handleCol: number;
  matchKey: string;
  editing: { pos: Pos; value: string } | null;
  editorRef: React.RefObject<HTMLInputElement | null>;
  setEditValue: (v: string) => void;
  onEditorKey: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onEditorBlur: () => void;
  label: string;
  rowStyle?: CSSProperties;
  sticky: number | null;
  colStickyStyle: (i: number) => CSSProperties | undefined;
  onMouseDown: (r: number, c: number, e: React.MouseEvent) => void;
  onEnter: (r: number, c: number) => void;
  onDouble: (r: number, c: number) => void;
  onFillStart: (e: React.MouseEvent) => void;
  widthsKey: string;
}

const GridRow = memo(
  function GridRow(p: RowProps) {
    const [s1, s2] = p.sel ? p.sel.split('-').map(Number) : [-1, -2];
    const [f1, f2] = p.fill ? p.fill.split('-').map(Number) : [-1, -2];
    const matches = new Set(p.matchKey ? p.matchKey.split(',') : []);
    const stickyTop: CSSProperties | undefined = p.sticky !== null ? { position: 'sticky', top: p.sticky, zIndex: 3 } : undefined;
    return (
      <tr style={p.rowStyle}>
        <td
          className="bg-slate-100 text-center text-[10px] text-slate-500"
          style={{ position: 'sticky', left: 0, zIndex: p.sticky !== null ? 5 : 2, ...(p.sticky !== null ? { top: p.sticky } : {}) }}
        >
          {p.label}
        </td>
        {p.columns.map((col, c) => {
          const cell = p.getCell(p.r, c);
          const cls = [
            cell.numeric ? 'num' : '',
            cell.editable ? '' : cell.formula ? 'formula' : 'ro',
            cell.className ?? '',
            c >= s1 && c <= s2 ? 'sel' : '',
            c >= f1 && c <= f2 ? 'sel' : '',
            p.active === c ? 'active' : '',
            matches.has(`${p.r}:${c}`) ? 'match' : '',
          ].join(' ');
          const colSticky = p.colStickyStyle(c);
          const style: CSSProperties = {
            background: col.frozen ? '#fff' : undefined,
            ...cell.style,
            ...colSticky,
            ...(stickyTop ? { ...stickyTop, zIndex: colSticky ? 5 : 3, background: cell.style?.background ?? '#fff' } : {}),
          };
          const isEditing = p.editing && p.editing.pos.c === c;
          return (
            <td
              key={col.key}
              className={cls}
              style={style}
              title={cell.title ?? (cell.display.length > 12 ? cell.display : undefined)}
              onMouseDown={(e) => p.onMouseDown(p.r, c, e)}
              onMouseEnter={() => p.onEnter(p.r, c)}
              onDoubleClick={() => p.onDouble(p.r, c)}
            >
              {isEditing ? (
                <input
                  ref={p.editorRef}
                  className="cell-editor"
                  value={p.editing!.value}
                  onChange={(e) => p.setEditValue(e.target.value)}
                  onKeyDown={p.onEditorKey}
                  onBlur={p.onEditorBlur}
                  onMouseDown={(e) => e.stopPropagation()}
                />
              ) : (
                cell.display
              )}
              {p.handleCol === c && !isEditing && <span className="fill-handle" onMouseDown={p.onFillStart} />}
            </td>
          );
        })}
      </tr>
    );
  },
  (a, b) =>
    a.dataVersion === b.dataVersion &&
    a.sel === b.sel &&
    a.fill === b.fill &&
    a.active === b.active &&
    a.handleCol === b.handleCol &&
    a.matchKey === b.matchKey &&
    a.editing === b.editing &&
    a.label === b.label &&
    a.sticky === b.sticky &&
    a.columns === b.columns &&
    a.widthsKey === b.widthsKey &&
    a.onMouseDown === b.onMouseDown &&
    a.onEnter === b.onEnter &&
    a.onFillStart === b.onFillStart &&
    a.getCell === b.getCell,
);
