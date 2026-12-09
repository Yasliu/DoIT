import {
  BookmarkSimpleIcon,
  CircleDashedIcon,
  CircleHalfIcon,
  CircleIcon,
  ClockIcon,
  HourglassIcon,
  type Icon,
} from "@phosphor-icons/react";
import type { BoardLane } from "../lib/boardLanes";

const PRESET_ICONS: Record<string, Icon> = {
  todo: CircleDashedIcon,
  doing: CircleHalfIcon,
  done: CircleIcon,
  later: ClockIcon,
  waiting: HourglassIcon,
  reference: BookmarkSimpleIcon,
};

/** A lane's icon in the default design: the presets have their own, lanes the user made a ring. */
export function LaneIcon({ lane, size = 14, className }: { lane: BoardLane; size?: number; className?: string }) {
  const Glyph = PRESET_ICONS[lane] ?? CircleIcon;
  return <Glyph size={size} weight={lane === "done" ? "fill" : "regular"} className={className} data-lane-icon={lane} />;
}
