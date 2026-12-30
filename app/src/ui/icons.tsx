// The app's icons: Lucide (lucide-react-native), drawn with react-native-svg, so they look the same on every platform and
// need no icon font (memr.io's style-src policy would have to allow the font's @font-face). Decorative: the text beside
// each one names it, so they are hidden from screen readers.
// One module per icon: Metro does not tree-shake, so the package's index would bring all of them.
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Calendar from "lucide-react-native/icons/calendar";
import CheckMark from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import History from "lucide-react-native/icons/history";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import ListChecks from "lucide-react-native/icons/list-checks";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Rows3 from "lucide-react-native/icons/rows-3";
import Scan from "lucide-react-native/icons/scan";
import Search from "lucide-react-native/icons/search";
import Settings from "lucide-react-native/icons/settings";
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal";
import StickyNote from "lucide-react-native/icons/sticky-note";
import type { Tab } from "../core/routes";

const TAB_ICONS: Record<Tab, typeof CheckMark> = {
  todos: ListChecks, notes: StickyNote, timeline: Rows3, changes: History, settings: Settings,
};

type Props = { size?: number; color: string; strokeWidth?: number };
const hidden = { "aria-hidden": true, focusable: false } as object;

/** A view's icon in the sidebar and the tab bar. */
export function TabIcon({ tab, size = 18, color }: Props & { tab: Tab }) {
  const Icon = TAB_ICONS[tab];
  return <Icon size={size} color={color} strokeWidth={2} {...hidden} />;
}

export const Tick = ({ size = 12, color, strokeWidth = 3 }: Props) => <CheckMark size={size} color={color} strokeWidth={strokeWidth} {...hidden} />;
export const Disclosure = ({ open, size = 14, color }: Props & { open: boolean }) =>
  open ? <ChevronDown size={size} color={color} {...hidden} /> : <ChevronRight size={size} color={color} {...hidden} />;

/** The date field's button that opens the calendar. */
export const CalendarIcon = ({ size = 18, color }: Props) => <Calendar size={size} color={color} strokeWidth={2} {...hidden} />;

/** A link out of the app (a deployment's own pages, Extensions.links). */
export const OutIcon = ({ size = 18, color }: Props) => <ArrowUpRight size={size} color={color} strokeWidth={2} {...hidden} />;

/** The phone app's header buttons, and the graph's "Fit". */
const ACTION_ICONS = { add: Plus, search: Search, options: SlidersHorizontal, edit: Pencil, more: Ellipsis, fit: Scan };
export function ActionIcon({ name, size = 22, color }: Props & { name: keyof typeof ACTION_ICONS }) {
  const Icon = ACTION_ICONS[name];
  return <Icon size={size} color={color} strokeWidth={2} {...hidden} />;
}

export const BackIcon = ({ size = 26, color }: Props) => <ChevronLeft size={size} color={color} {...hidden} />;
export const Chevron = ({ left, size = 20, color }: Props & { left?: boolean }) => left ? <ChevronLeft size={size} color={color} {...hidden} /> : <ChevronRight size={size} color={color} {...hidden} />;
