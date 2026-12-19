import type { JSX } from '@solidjs/web'
import {
  AlertTriangle as AlertTriangleNode,
  Volume2 as Volume2Node,
  VolumeX as VolumeXNode,
  Archive as ArchiveNode,
  ArrowDown as ArrowDownNode,
  ArrowLeft as ArrowLeftNode,
  ArrowUpDown as ArrowUpDownNode,
  ArrowUp as ArrowUpNode,
  Bell as BellNode,
  Blocks as BlocksNode,
  BookOpen as BookOpenNode,
  Bot as BotNode,
  CheckCheck as CheckCheckNode,
  CheckCircle2 as CheckCircle2Node,
  Check as CheckNode,
  ChevronDown as ChevronDownNode,
  ChevronLeft as ChevronLeftNode,
  ChevronRight as ChevronRightNode,
  ChevronUp as ChevronUpNode,
  CircleAlert as CircleAlertNode,
  CircleDashed as CircleDashedNode,
  CircleDot as CircleDotNode,
  Circle as CircleNode,
  Clock3 as Clock3Node,
  Clock as ClockNode,
  Code2 as Code2Node,
  Command as CommandNode,
  Copy as CopyNode,
  CornerDownLeft as CornerDownLeftNode,
  Cpu as CpuNode,
  Download as DownloadNode,
  ExternalLink as ExternalLinkNode,
  FileCode2 as FileCode2Node,
  FileCode as FileCodeNode,
  File as FileNode,
  FilePen as FilePenNode,
  FileText as FileTextNode,
  Folder as FolderNode,
  FolderOpen as FolderOpenNode,
  GitBranch as GitBranchNode,
  GitFork as GitForkNode,
  Globe as GlobeNode,
  GripVertical as GripVerticalNode,
  House as HouseNode,
  type IconNode,
  Info as InfoNode,
  Inbox as InboxNode,
  Keyboard as KeyboardNode,
  LayoutList as LayoutListNode,
  ListOrdered as ListOrderedNode,
  Loader2 as Loader2Node,
  Lock as LockNode,
  LogIn as LogInNode,
  LogOut as LogOutNode,
  Maximize2 as Maximize2Node,
  MessageCircle as MessageCircleNode,
  MessageCircleQuestion as MessageCircleQuestionNode,
  MessageSquare as MessageSquareNode,
  Minimize2 as Minimize2Node,
  Monitor as MonitorNode,
  MonitorCog as MonitorCogNode,
  Moon as MoonNode,
  MoreHorizontal as MoreHorizontalNode,
  Camera as CameraNode,
  MousePointerClick as MousePointerClickNode,
  MoreVertical as MoreVerticalNode,
  Package as PackageNode,
  Palette as PaletteNode,
  PanelBottomOpen as PanelBottomOpenNode,
  PanelLeft as PanelLeftNode,
  PanelLeftClose as PanelLeftCloseNode,
  PanelRight as PanelRightNode,
  Paperclip as PaperclipNode,
  Pencil as PencilNode,
  Pin as PinNode,
  PinOff as PinOffNode,
  Plus as PlusNode,
  RefreshCw as RefreshCwNode,
  ReplaceAll as ReplaceAllNode,
  Replace as ReplaceNode,
  RotateCcw as RotateCcwNode,
  Save as SaveNode,
  Search as SearchNode,
  Settings as SettingsNode,
  ShieldAlert as ShieldAlertNode,
  Shield as ShieldNode,
  SlidersHorizontal as SlidersHorizontalNode,
  Sparkles as SparklesNode,
  Square as SquareNode,
  Sun as SunNode,
  Terminal as TerminalNode,
  TextQuote as TextQuoteNode,
  TerminalSquare as TerminalSquareNode,
  ToggleLeft as ToggleLeftNode,
  Trash2 as Trash2Node,
  WandSparkles as WandSparklesNode,
  Wrench as WrenchNode,
  X as XNode,
  Zap as ZapNode,
} from 'lucide'
import { type Component, omit } from 'solid-js'

export interface LucideIconProps extends JSX.SvgSVGAttributes<SVGSVGElement> {
  size?: number | string
  color?: string
  strokeWidth?: number | string
  absoluteStrokeWidth?: boolean
}

type SupportedSvgTag = 'path' | 'circle' | 'rect' | 'line' | 'polyline' | 'polygon' | 'ellipse'

function isSupportedSvgTag(tag: string): tag is SupportedSvgTag {
  return (
    tag === 'path' ||
    tag === 'circle' ||
    tag === 'rect' ||
    tag === 'line' ||
    tag === 'polyline' ||
    tag === 'polygon' ||
    tag === 'ellipse'
  )
}

function renderNode([tag, attrs]: IconNode[number]): JSX.Element {
  if (!isSupportedSvgTag(tag)) {
    throw new Error(`Unsupported Lucide SVG tag: ${tag}`)
  }
  switch (tag) {
    case 'path':
      return <path {...attrs} />
    case 'circle':
      return <circle {...attrs} />
    case 'rect':
      return <rect {...attrs} />
    case 'line':
      return <line {...attrs} />
    case 'polyline':
      return <polyline {...attrs} />
    case 'polygon':
      return <polygon {...attrs} />
    case 'ellipse':
      return <ellipse {...attrs} />
    default: {
      const exhaustive: never = tag
      return exhaustive
    }
  }
}

function createIcon(iconNode: IconNode): Component<LucideIconProps> {
  return (props) => {
    const rest = omit(props, 'size', 'color', 'strokeWidth', 'absoluteStrokeWidth', 'class')
    const size = () => props.size ?? 24
    const strokeWidth = () => {
      const width = Number(props.strokeWidth ?? 2)
      return props.absoluteStrokeWidth ? (width * 24) / Number(size()) : width
    }
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width={size()}
        height={size()}
        viewBox="0 0 24 24"
        fill="none"
        stroke={props.color ?? 'currentColor'}
        stroke-width={strokeWidth()}
        stroke-linecap="round"
        stroke-linejoin="round"
        class={props.class ? `lucide ${props.class}` : 'lucide'}
        {...rest}
      >
        {iconNode.map(renderNode)}
      </svg>
    )
  }
}

export const AlertTriangle = createIcon(AlertTriangleNode)
export const Archive = createIcon(ArchiveNode)
export const ArrowDown = createIcon(ArrowDownNode)
export const ArrowLeft = createIcon(ArrowLeftNode)
export const ArrowUp = createIcon(ArrowUpNode)
export const ArrowUpDown = createIcon(ArrowUpDownNode)
export const Bell = createIcon(BellNode)
export const Blocks = createIcon(BlocksNode)
export const BookOpen = createIcon(BookOpenNode)
export const Bot = createIcon(BotNode)
export const Check = createIcon(CheckNode)
export const CheckCheck = createIcon(CheckCheckNode)
export const CheckCircle2 = createIcon(CheckCircle2Node)
export const ChevronDown = createIcon(ChevronDownNode)
export const ChevronLeft = createIcon(ChevronLeftNode)
export const Camera = createIcon(CameraNode)
export const ChevronRight = createIcon(ChevronRightNode)
export const ChevronUp = createIcon(ChevronUpNode)
export const Circle = createIcon(CircleNode)
export const CircleDashed = createIcon(CircleDashedNode)
export const CircleDot = createIcon(CircleDotNode)
export const CircleAlert = createIcon(CircleAlertNode)
export const Clock = createIcon(ClockNode)
export const Clock3 = createIcon(Clock3Node)
export const Code2 = createIcon(Code2Node)
export const Command = createIcon(CommandNode)
export const Copy = createIcon(CopyNode)
export const CornerDownLeft = createIcon(CornerDownLeftNode)
export const Cpu = createIcon(CpuNode)
export const Download = createIcon(DownloadNode)
export const ExternalLink = createIcon(ExternalLinkNode)
export const File = createIcon(FileNode)
export const FileCode = createIcon(FileCodeNode)
export const FileCode2 = createIcon(FileCode2Node)
export const FilePen = createIcon(FilePenNode)
export const FileText = createIcon(FileTextNode)
export const Folder = createIcon(FolderNode)
export const FolderOpen = createIcon(FolderOpenNode)
export const GitBranch = createIcon(GitBranchNode)
export const GitFork = createIcon(GitForkNode)
export const Globe = createIcon(GlobeNode)
export const GripVertical = createIcon(GripVerticalNode)
export const House = createIcon(HouseNode)
export const Info = createIcon(InfoNode)
export const Inbox = createIcon(InboxNode)
export const Keyboard = createIcon(KeyboardNode)
export const LayoutList = createIcon(LayoutListNode)
export const ListOrdered = createIcon(ListOrderedNode)
export const Loader2 = createIcon(Loader2Node)
export const Lock = createIcon(LockNode)
export const LogIn = createIcon(LogInNode)
export const LogOut = createIcon(LogOutNode)
export const Maximize2 = createIcon(Maximize2Node)
export const MessageCircle = createIcon(MessageCircleNode)
export const MessageCircleQuestion = createIcon(MessageCircleQuestionNode)
export const MessageSquare = createIcon(MessageSquareNode)
export const Minimize2 = createIcon(Minimize2Node)
export const Monitor = createIcon(MonitorNode)
export const MonitorCog = createIcon(MonitorCogNode)
export const Moon = createIcon(MoonNode)
export const MoreHorizontal = createIcon(MoreHorizontalNode)
export const MousePointerClick = createIcon(MousePointerClickNode)
export const MoreVertical = createIcon(MoreVerticalNode)
export const Package = createIcon(PackageNode)
export const Palette = createIcon(PaletteNode)
export const PanelBottomOpen = createIcon(PanelBottomOpenNode)
export const PanelLeft = createIcon(PanelLeftNode)
export const PanelLeftClose = createIcon(PanelLeftCloseNode)
export const PanelRight = createIcon(PanelRightNode)
export const Paperclip = createIcon(PaperclipNode)
export const Pencil = createIcon(PencilNode)
export const Pin = createIcon(PinNode)
export const PinOff = createIcon(PinOffNode)
export const Plus = createIcon(PlusNode)
export const RefreshCw = createIcon(RefreshCwNode)
export const Replace = createIcon(ReplaceNode)
export const ReplaceAll = createIcon(ReplaceAllNode)
export const RotateCcw = createIcon(RotateCcwNode)
export const Save = createIcon(SaveNode)
export const Search = createIcon(SearchNode)
export const Settings = createIcon(SettingsNode)
export const Shield = createIcon(ShieldNode)
export const ShieldAlert = createIcon(ShieldAlertNode)
export const SlidersHorizontal = createIcon(SlidersHorizontalNode)
export const Sparkles = createIcon(SparklesNode)
export const Square = createIcon(SquareNode)
export const Sun = createIcon(SunNode)
export const Terminal = createIcon(TerminalNode)
export const TextQuote = createIcon(TextQuoteNode)
export const TerminalSquare = createIcon(TerminalSquareNode)
export const ToggleLeft = createIcon(ToggleLeftNode)
export const Trash2 = createIcon(Trash2Node)
export const Volume2 = createIcon(Volume2Node)
export const VolumeX = createIcon(VolumeXNode)
export const WandSparkles = createIcon(WandSparklesNode)
export const Wrench = createIcon(WrenchNode)
export const X = createIcon(XNode)
export const Zap = createIcon(ZapNode)
