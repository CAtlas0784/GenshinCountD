/**
 * Atmospheric background layers: deep twilight gradient, bottom blue aurora, faint bottom
 * diamond-star pattern, subtle stars, halftone grain, scanlines, and vignette.
 */
export function Atmosphere({ tension = 0, zero = false }: { tension?: number; zero?: boolean }) {
  const auroraOpacity = zero ? 0.52 : 0.14 + tension * 0.62;
  const starRowOpacity = zero ? 0.14 : 0.04 + tension * 0.14;

  return (
    <div className="atmosphere" aria-hidden data-zero={zero ? 'true' : 'false'}>
      <div className="atmosphere-base" />
      <div className="atmosphere-bloom" />
      <div className="atmosphere-beam" />
      <div
        className="atmosphere-aurora"
        data-zero={zero ? 'true' : 'false'}
        style={{ opacity: auroraOpacity }}
      />
      <div className="atmosphere-bottom-stars" style={{ opacity: starRowOpacity }} />
      <div className="atmosphere-dots" />
      <div className="atmosphere-stars" />
      <div className="atmosphere-grain" />
      <div className="atmosphere-scanlines" />
      <div className="atmosphere-vignette" />
    </div>
  );
}
