// A small inline busy indicator (decorative: the text beside it carries the state). Reduced motion stops it (globals.css).
export default function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="ep-spinner"
      style={{ width: 14, height: 14, borderRadius: '50%', border: '2px solid var(--line)', borderTopColor: 'var(--ink)', animation: 'ep-spin .8s linear infinite', display: 'inline-block', flex: 'none' }}
    />
  );
}
