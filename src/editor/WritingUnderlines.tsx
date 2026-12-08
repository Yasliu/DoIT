import type { UnderlineRect } from "../lib/writingCheck";

export function WritingUnderlines({ underlines }: { underlines: UnderlineRect[] }) {
  if (underlines.length === 0) return null;
  return (
    <div className="writing-underlines" aria-hidden="true">
      {underlines.map((u) => (
        <span
          key={u.key}
          className="writing-underline"
          data-kind={u.kind}
          style={{ left: u.left, top: u.top, width: u.width }}
        />
      ))}
    </div>
  );
}
