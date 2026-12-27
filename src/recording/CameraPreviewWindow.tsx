import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { cameraLink, cameraRequest } from './cameraPreview';
import './cameraPreview.css';

export function CameraPreviewWindow() {
  const video = useRef<HTMLVideoElement>(null);
  const [chinese, setChinese] = useState(false);
  const drag = useRef<number | null>(null);
  const pending = useRef(Promise.resolve<unknown>(undefined));
  const lastMove = useRef(0);
  const lastWheel = useRef(0);
  const ready = useRef(false);
  const tr = (en: string, zh: string) => chinese ? zh : en;
  const send = (action: string, args?: object) => {
    pending.current = pending.current.then(() => cameraRequest(action, args)).catch(() => {});
  };
  useEffect(() => {
    let mounted = true;
    let disconnect: (() => void) | undefined;
    const player = video.current;
    void cameraRequest<{ token: string; chinese: boolean }>('info').then(info => {
      if (!mounted || !player) return;
      setChinese(info.chinese);
      const link = cameraLink(info.token, false);
      link.negotiate(undefined, player);
      disconnect = () => { player.srcObject = null; link.close(); };
    }).catch(() => {});
    return () => { mounted = false; disconnect?.(); };
  }, []);

  function start(event: PointerEvent<HTMLDivElement>, moveOnly = false) {
    if (event.button !== 0 || drag.current !== null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const edge = (offset: number, extent: number) => offset < 14 ? -1 : offset > extent - 14 ? 1 : 0;
    const horizontal = edge(x, rect.width);
    const vertical = edge(y, rect.height);
    const resize = horizontal && vertical && !moveOnly;
    drag.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    send('drag_start', { horizontal: resize ? horizontal : 0, vertical: resize ? vertical : 0 });
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (drag.current !== event.pointerId) return;
    drag.current = null;
    send('drag_end');
  }
  const controls = [
    [tr('Move camera preview', '移动摄像头预览'), '⠿', 'move'],
    [tr('Decrease size', '缩小'), '−', 'smaller'],
    [tr('Increase size', '放大'), '+', 'larger'],
    [tr('Enlarge or restore', '放大或恢复'), '↗', 'enlarge'],
    [tr('Hide preview', '隐藏预览'), '×', 'hide'],
  ];
  return <div className="camera-preview-surface"
    onPointerDown={event => {
      const button = (event.target as HTMLElement).closest('button');
      if (!button || button.dataset.cameraAction === 'move') start(event, !!button);
    }}
    onPointerMove={event => {
      if (drag.current === event.pointerId && performance.now() - lastMove.current >= 33) {
        lastMove.current = performance.now();
        send('drag');
      }
    }}
    onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
    onDoubleClick={event => { if (!(event.target as HTMLElement).closest('button')) send('enlarge'); }}
    onWheel={event => {
      if (event.deltaY && performance.now() - lastWheel.current >= 60) {
        lastWheel.current = performance.now();
        send('resize', { direction: event.deltaY < 0 ? 1 : -1 });
      }
    }}>
    <video ref={video} autoPlay muted playsInline onPlaying={() => {
      if (!ready.current) { ready.current = true; send('ready'); }
    }} />
    <div className="camera-preview-strip">
      {controls.map(([label, symbol, action]) => <button key={action} type="button"
        aria-label={label} data-camera-action={action}
        onClick={() => {
          if (action === 'smaller' || action === 'larger') send('resize', { direction: action === 'larger' ? 1 : -1 });
          else if (action !== 'move') send(action);
        }}>{symbol}<span className="camera-preview-tooltip" aria-hidden="true">{label}</span></button>)}
    </div>
  </div>;
}
