'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';

export interface ConstellationNodeItem {
  id: string;
  label: string;
  sub: string;
  score: string;
  x: number;
  y: number;
  color: string;
  r: number;
}

interface ConstellationViewProps {
  nodes: ConstellationNodeItem[];
  edges: Array<[number, number]>;
  onOpenMatchDrawer: () => void;
  onToast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}

export function ConstellationView({
  nodes,
  edges,
  onOpenMatchDrawer,
  onToast,
}: ConstellationViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selected, setSelected] = useState<ConstellationNodeItem | null>(nodes[0] ?? null);
  const [zoom, setZoom] = useState(1);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.parentElement) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Subtle dot grid
    ctx.fillStyle = '#cbd5e1';
    for (let x = 20; x < canvas.width; x += 28) {
      for (let y = 20; y < canvas.height; y += 28) {
        ctx.beginPath();
        ctx.arc(x, y, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const toScreen = (nx: number, ny: number) => ({
      px: cx + (nx * canvas.width - cx) * zoom,
      py: cy + (ny * canvas.height - cy) * zoom,
    });

    // Draw edges
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.5;
    for (const [i, j] of edges) {
      const a = nodes[i];
      const b = nodes[j];
      if (!a || !b) continue;
      const pa = toScreen(a.x, a.y);
      const pb = toScreen(b.x, b.y);
      ctx.beginPath();
      ctx.moveTo(pa.px, pa.py);
      ctx.lineTo(pb.px, pb.py);
      ctx.stroke();
    }

    // Draw nodes
    for (const n of nodes) {
      const { px, py } = toScreen(n.x, n.y);
      const radius = n.r * zoom;

      // Soft halo
      ctx.beginPath();
      ctx.arc(px, py, radius + 7, 0, Math.PI * 2);
      ctx.fillStyle = `${n.color}20`;
      ctx.fill();

      // Node circle
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // ID label
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.max(9, Math.round(11 * zoom))}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.id, px, py);

      // Node name
      ctx.fillStyle = '#334155';
      ctx.font = `500 ${Math.max(9, Math.round(11 * zoom))}px Inter, sans-serif`;
      ctx.fillText(n.label, px, py + radius + 16);
    }
  }, [edges, nodes, zoom]);

  useEffect(() => {
    draw();
    window.addEventListener('resize', draw);
    return () => window.removeEventListener('resize', draw);
  }, [draw]);

  function handleCanvasClick(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;

    for (const n of nodes) {
      const px = cx + (n.x * canvas.width - cx) * zoom;
      const py = cy + (n.y * canvas.height - cy) * zoom;
      const dist = Math.hypot(mx - px, my - py);
      if (dist <= n.r * zoom + 8) {
        setSelected(n);
        onToast(`Nó selecionado: ${n.label}`, 'info');
        break;
      }
    }
  }

  const cardNode = selected ?? nodes[0] ?? null;

  return (
    <div className="flex-1 flex flex-col h-full w-full relative bg-[#f8fafc] fade-in">
      <div className="p-4 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2 z-10">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            ContextualConstellation · Constelação Contextual
          </h2>
          <p className="text-[11px] text-slate-500">
            Grafo de afinidade semântica entre talentos, vagas e competências auditadas
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-500" /> Nó Desconectado (Órfão)
          </span>
          <span className="text-[11px] px-2.5 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-200 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-blue-600" /> Alta Afinidade
          </span>
        </div>
      </div>

      <div className="flex-1 relative overflow-hidden">
        <canvas
          ref={canvasRef}
          onClick={handleCanvasClick}
          className="w-full h-full block cursor-grab active:cursor-grabbing"
        />

        {cardNode && (
          <div className="absolute bottom-6 left-6 bg-white/95 backdrop-blur border border-slate-200 rounded-xl shadow-lg p-3.5 w-64 fade-in">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2.5">
                <div
                  className="w-9 h-9 rounded-full text-white font-bold text-xs flex items-center justify-center shrink-0"
                  style={{ backgroundColor: cardNode.color }}
                >
                  {cardNode.id}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 truncate">
                    {cardNode.label}
                  </div>
                  <div className="text-[10px] text-slate-500 truncate">{cardNode.sub}</div>
                </div>
              </div>
              <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                {cardNode.score}
              </span>
            </div>
            <div className="text-[10px] text-slate-600 bg-slate-50 p-2 rounded-lg border border-slate-100 mb-2.5">
              Clique nos nós do grafo para explorar conexões entre competências e candidatos.
            </div>
            <button
              type="button"
              onClick={onOpenMatchDrawer}
              className="w-full py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 rounded-lg text-[11px] font-medium transition-colors"
            >
              Abrir MatchExplainDrawer
            </button>
          </div>
        )}

        <div className="absolute bottom-6 right-6 flex flex-col gap-1 bg-white border border-slate-200 rounded-lg p-1 shadow-sm">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
            className="p-1.5 hover:bg-slate-100 rounded text-slate-600 transition-colors"
            title="Zoom +"
            aria-label="Aumentar zoom"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(2))))}
            className="p-1.5 hover:bg-slate-100 rounded text-slate-600 transition-colors"
            title="Zoom -"
            aria-label="Diminuir zoom"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              onToast('Grafo centralizado.', 'info');
            }}
            className="p-1.5 hover:bg-slate-100 rounded text-slate-600 transition-colors"
            title="Centralizar"
            aria-label="Centralizar grafo"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
