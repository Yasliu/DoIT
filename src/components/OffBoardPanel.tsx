import { useState } from "react";
import { DotsThreeIcon, EyeIcon, PlusIcon } from "@phosphor-icons/react";
import { laneNameProblem, type BoardLane, type Lane } from "../lib/boardLanes";
import { AnchoredMenu } from "./AnchoredMenu";
import { LaneIcon } from "./laneIcons";

interface OffBoardPanelProps {
  /** Every lane; the panel lists those off the Board. */
  lanes: readonly Lane[];
  counts: Record<BoardLane, number>;
  /** A dragged note is over the panel, and over this lane's row (if any). */
  dropOver: boolean;
  dropLane: BoardLane | null;
  onShow: (id: BoardLane) => void;
  onShowAll: () => void;
  onCreate: (name: string) => void;
}

/**
 * The Board's right-hand panel: the lanes kept off the Board, with their note counts. Clicking one
 * puts it on the Board; dropping a note on one moves the note there. New lanes start here.
 */
export function OffBoardPanel({ lanes, counts, dropOver, dropLane, onShow, onShowAll, onCreate }: OffBoardPanelProps) {
  const off = lanes.filter((l) => !l.shown);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const problem = name.trim() ? laneNameProblem(lanes, name) : null;

  const finish = (save: boolean) => {
    if (save && name.trim() && !problem) onCreate(name);
    setNaming(false);
    setName("");
  };

  return (
    <aside data-off-board="" data-over={dropOver || undefined} className="board-off" aria-label="Off the board">
      <div className="board-off-head">
        <h2>Off the board</h2>
        <button
          type="button"
          className="board-off-icon"
          data-open={menu ? "" : undefined}
          aria-label="Off the board options"
          onClick={(e) => setMenu(e.currentTarget.getBoundingClientRect())}
        >
          <DotsThreeIcon size={14} />
        </button>
      </div>
      <div className="board-off-rule" />
      <div className="board-off-list">
        {off.map((l) => (
          <button
            key={l.id}
            type="button"
            data-off-lane={l.id}
            data-over={dropLane === l.id || undefined}
            className="board-off-row"
            title={`Put ${l.name} on the board`}
            onClick={() => onShow(l.id)}
          >
            <LaneIcon lane={l.id} />
            <span className="board-off-name">{l.name}</span>
            <span className="board-off-count">{counts[l.id] ?? 0}</span>
          </button>
        ))}
        {naming ? (
          <div className="board-off-input" data-problem={problem ? "" : undefined}>
            <LaneIcon lane="" />
            <input
              autoFocus
              value={name}
              maxLength={40}
              placeholder="Lane name"
              aria-label="New lane name"
              aria-invalid={Boolean(problem) || undefined}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") finish(true);
                if (e.key === "Escape") {
                  e.stopPropagation();
                  finish(false);
                }
              }}
              onBlur={() => finish(true)}
            />
          </div>
        ) : (
          <button type="button" className="board-off-row" data-new="" onClick={() => setNaming(true)}>
            <PlusIcon size={14} />
            <span className="board-off-name">New lane</span>
          </button>
        )}
        {naming && problem && <p className="board-off-problem">{problem}</p>}
      </div>
      <p className="board-off-hint">Drop a note on a lane to move it there. Click a lane to put it on the board.</p>
      {menu && (
        <AnchoredMenu
          anchor={menu}
          label="Off the board options"
          onClose={() => setMenu(null)}
          items={[
            {
              key: "show-all",
              label: "Show all lanes",
              icon: <EyeIcon size={15} />,
              disabled: off.length === 0,
              onSelect: onShowAll,
            },
          ]}
        />
      )}
    </aside>
  );
}
