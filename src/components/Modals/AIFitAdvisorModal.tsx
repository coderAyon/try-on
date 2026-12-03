import React, { useEffect, useRef, useState } from 'react';
import { X, Sparkles, ArrowRight, RefreshCw, Camera, ScanFace, Ruler } from 'lucide-react';
import { FaceMeasurements, SunglassesProduct, TrackingStats } from '../../types';
import { suggestFrames, FrameShape, LiveFaceAdvisor } from '../../utils/faceFitAdvisor';
import { ProductThumbnail } from '../Catalog/ProductThumbnail';

function ShapePreview({ shape }: { shape: FrameShape }) {
  const paths: Record<FrameShape, string> = {
    Round: 'M12 24a14 14 0 1 0 28 0a14 14 0 1 0-28 0',
    Oval: 'M8 24a18 11 0 1 0 36 0a18 11 0 1 0-36 0',
    Square: 'M10 13h32v22H10z',
    Flat: 'M8 15h36l-4 15q-14 8-28 0z',
    Geometric: 'M16 11h20l10 13-10 13H16L6 24z',
    Aviator: 'M10 15q16-7 32 0l-3 17q-10 12-22 2z',
  };
  return <svg viewBox="0 0 110 48" width="110" height="48" aria-label={shape + ' frame preview'}><g fill="#ede0fc" stroke="#7c3aed" strokeWidth="2.2" strokeLinejoin="round"><path d={paths[shape]} /><path d={paths[shape]} transform="translate(56 0)" /><path d="M44 20q8-5 14 0" fill="none" /></g></svg>;
}

interface Props { isOpen: boolean; onClose: () => void; onSelectProduct: (product: SunglassesProduct) => void; stats: TrackingStats; products: SunglassesProduct[]; cameraEnabled: boolean; onEnableCamera: () => void; activeProduct: SunglassesProduct; mirror: boolean; cameraMessage: string; cameraError: string }
export const AIFitAdvisorModal: React.FC<Props> = ({ isOpen, onClose, onSelectProduct, stats, products, cameraEnabled, onEnableCamera, activeProduct, mirror, cameraMessage, cameraError }) => {
  const [measurement, setMeasurement] = useState<FaceMeasurements | null>(null);
  const advisor = useRef(new LiveFaceAdvisor());
  const liveStats = useRef(stats); liveStats.current = stats;
  const [progress, setProgress] = useState(0);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const startScan = () => { advisor.current.reset(Date.now()); setProgress(0); setMeasurement(null); };
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) { setMeasurement(null); return; }
    startScan();
    const previous = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => { document.body.style.overflow = overflow; previous?.focus(); };
  }, [isOpen]);
  useEffect(() => {
    if (!isOpen) return;
    const update = () => {
      const latest = liveStats.current;
      const state = advisor.current.update(latest.faceMeasurements, cameraEnabled && latest.faceDetected, Date.now());
      setProgress(state.progress);
      setMeasurement(state.measurement);
    };
    update();
    // Expire the displayed result even if the camera stops publishing stats.
    const timer = window.setInterval(update, 200);
    return () => window.clearInterval(timer);
  }, [isOpen, stats, cameraEnabled]);
  useEffect(() => {
    if (!isOpen) return;
    let frame = 0;
    const draw = () => {
      const source = document.getElementById('landmarkCameraCanvas') as HTMLCanvasElement | null;
      const glasses = document.getElementById('landmarkGlassesCanvas') as HTMLCanvasElement | null;
      if (source && source.width > 0 && source.height > 0) for (const [target, overlay] of [[before.current, false], [after.current, true]] as const) {
        if (!target) continue;
        if (target.width !== source.width || target.height !== source.height) { target.width = source.width; target.height = source.height; }
        const ctx = target.getContext('2d');
        if (!ctx) continue;
        ctx.save(); ctx.clearRect(0, 0, target.width, target.height);
        if (mirror) { ctx.translate(target.width, 0); ctx.scale(-1, 1); }
        ctx.drawImage(source, 0, 0);
        if (overlay && glasses && glasses.width > 0 && glasses.height > 0) ctx.drawImage(glasses, 0, 0, target.width, target.height);
        ctx.restore();
      }
      frame = requestAnimationFrame(draw);
    };
    draw(); return () => cancelAnimationFrame(frame);
  }, [isOpen, measurement, mirror]);
  if (!isOpen) return null;
  const result = measurement ? suggestFrames(measurement, products) : null;
  const scanMessages = {
    'turn-forward': 'Face the camera straight on and keep your head level.',
    'move-closer': 'Move a little closer so your face is large enough to measure.',
    'keep-visible': 'Keep your forehead, chin and both cheeks inside the preview.',
    'relax-mouth': 'Relax your face and gently close your mouth for a consistent scan.',
    'invalid': 'The face landmarks are unclear. Improve the lighting and face forward.',
  };
  const measurementMessage = stats.faceMeasurementIssue ? scanMessages[stats.faceMeasurementIssue] : '';
  const scanPhase = !cameraEnabled || !stats.faceDetected ? 0 : progress < 35 ? 1 : progress < 75 ? 2 : 3;
  const scanPhases = ['Camera ready', 'Face detected', 'Measuring face', 'Comparing shapes', 'Preparing picks'];
  return <div className="fit-modal-backdrop" onClick={onClose}>
    <div ref={panel} className="fit-modal" role="dialog" aria-modal="true" aria-labelledby="fit-title" onClick={e => e.stopPropagation()} onKeyDown={e => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const controls = panel.current?.querySelectorAll<HTMLButtonElement>('button');
        if (!controls?.length) return;
        if (e.shiftKey && document.activeElement === controls[0]) { e.preventDefault(); controls[controls.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === controls[controls.length - 1]) { e.preventDefault(); controls[0].focus(); }
      }
    }}>
      <header className="fit-modal-header"><div><span className="section-eyebrow">AI-ASSISTED FACE FIT</span><h2 id="fit-title">Frames that complement you.</h2></div><button aria-label="Close fit advisor" onClick={onClose}><X size={20} /></button></header>
      {!result ? <div className={`fit-scan ${cameraEnabled ? 'is-scanning' : ''}`} aria-live="polite">
        <div className="fit-scan-icon" aria-hidden="true">{cameraEnabled ? <ScanFace size={32} /> : <Sparkles size={32} />}</div>
        <h3>{!cameraEnabled ? 'Allow your camera to find your fit' : stats.faceDetected ? 'Measuring your face shape' : 'Let the camera see your face'}</h3>
        <p>Face straight ahead with a relaxed, closed mouth, and keep your forehead and jaw visible. We measure proportions on your device and compare them with each frame shape. Your camera image stays on this device.</p>
        {!cameraEnabled ? <button className="frame-capture" onClick={onEnableCamera}><Camera size={16} /> Allow camera & analyze my face</button> : <>
          <canvas ref={before} className="fit-live-preview" aria-label="Live camera preview" />
          <div className="fit-scan-progress" role="status" aria-label={`Face analysis ${progress}%`}>
            <div className="fit-scan-steps">{scanPhases.slice(1).map((phase, index) => <span key={phase} className={scanPhase >= index + 1 ? 'is-complete' : ''}>{index < 2 ? <ScanFace size={14} /> : <Ruler size={14} />}{phase}</span>)}</div>
            <div className="fit-progress-track"><span style={{ width: `${progress}%` }} /></div>
            <span className="fit-scan-status">{cameraError || cameraMessage || measurementMessage || (stats.faceDetected ? `Measuring fresh face samples · ${progress}%` : 'Centre your face in the live preview.')}</span>
          </div>
          <button className="frame-capture" onClick={() => { startScan(); onEnableCamera(); }}><RefreshCw size={14} /> Restart scan</button>
        </>}</div> : <div className="fit-results fit-results-enter">
        <div className="fit-summary">
          <div style={{ flex: 1 }}>
            <span className="detail-label">ESTIMATED PROPORTION MATCH</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '4px' }}>
              <h3 style={{ margin: 0 }}>{result.confidence < 40 ? 'Mixed / uncertain' : result.shape}</h3>
              <span className="fit-confidence-badge">{result.confidence}% shape similarity</span>
            </div>
            <p style={{ marginTop: '8px' }}>{result.reason}</p>
            {result.confidence < 40 && <p>Your proportions sit between the reference shapes. The suggestions use the nearest match, rather than a definite shape diagnosis.</p>}
            <p><strong>First suggested frame shape: {result.recommendedShape ?? 'No suitable models available'}</strong>. Ranked using your measured proportions and available frame dimensions.</p>
            {result.scores && (
              <div className="fit-scores-breakdown">
                <span className="fit-scores-title">YOUR PROPORTION MATCH · ALL FACE SHAPES</span>
                <div className="fit-scores-grid">
                  {Object.entries(result.scores).map(([s, score]) => (
                    <div key={s} className={`fit-score-chip ${s === result.shape ? 'is-dominant' : ''}`}>
                      <span className="fit-score-name">{s}</span>
                      <div className="fit-score-bar">
                        <div className="fit-score-fill" style={{ width: `${score}%` }} />
                      </div>
                      <span className="fit-score-pct">{score}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button onClick={startScan}><RefreshCw size={14} /> Scan again</button>
        </div>
        <h3 className="fit-section-title">Your face, side by side</h3>
        <div className="fit-comparison"><figure><canvas ref={before} /><figcaption>Without frames</figcaption></figure><figure><canvas ref={after} /><figcaption>With {activeProduct.name}</figcaption></figure></div>
        <p className="fit-comparison-note">Select a recommended frame below to compare it live on your face. {stats.faceDetected ? 'Live face detected.' : 'Face tracking paused — centre your face to resume.'}</p>
        <div className="fit-ratios">
          <span>Face length / width <strong>{measurement!.heightToWidth.toFixed(2)}x</strong></span>
          <span>Jaw / cheek taper <strong>{measurement!.jawToCheek.toFixed(2)}x</strong></span>
          <span>Forehead / cheek <strong>{measurement!.foreheadToCheek.toFixed(2)}x</strong></span>
          <span>Forehead / jaw ratio <strong>{(measurement!.foreheadToJaw ?? (measurement!.foreheadToCheek / (measurement!.jawToCheek || 1))).toFixed(2)}x</strong></span>
          {measurement!.chinToJaw && <span>Lower-chin / jaw span <strong>{measurement!.chinToJaw.toFixed(2)}x</strong></span>}
          {measurement!.cheekToEye && <span>Cheek width / eye spacing <strong>{measurement!.cheekToEye.toFixed(2)}x</strong></span>}
        </div>
        <h3 className="fit-section-title">Recommended frame shape</h3>
        <div className="fit-shapes">{result.shapes.map(shape => <div key={shape}><ShapePreview shape={shape} /><span>{shape === 'Flat' ? 'Soft flat / browline' : shape}</span></div>)}</div>
        <h3 className="fit-section-title">{result.frames.length ? `Frames ranked for your proportions · ${result.frames.length} models` : 'No matching frames in this catalog yet'}</h3>
        <div className="fit-products">{result.frames.map(({ product, shape, fitNote }) => <button key={product.id} data-fit-product={product.id} aria-pressed={activeProduct.id === product.id} onClick={() => onSelectProduct(product)}><ProductThumbnail product={product} /><span className="detail-label">{shape} frame</span><h4>{product.brand} · {product.name}</h4><p>{fitNote}</p><p>{product.frameMaterial} · {product.polarized ? 'Polarized' : 'Non-polarized'} · {product.uvProtection}</p><p>Lens {product.dimensions.lensWidth} mm · Bridge {product.dimensions.bridgeWidth} mm · Temple {product.dimensions.templeLength} mm</p><span className="fit-try">{activeProduct.id === product.id ? 'Comparing now' : 'Compare on my face'} <ArrowRight size={13} /></span></button>)}</div>
      </div>}
      <footer>Measured on your device using MediaPipe face landmarks. Shape and width suggestions are approximate, not a measured prescription or guaranteed fit. No face photo is uploaded for this analysis.</footer>
    </div>
  </div>;
};
