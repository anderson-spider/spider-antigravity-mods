import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & {
  size?: number
}

function Svg({ size = 15, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  )
}

export function DeviceHubIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="4" y="1.5" width="8" height="13" rx="1.75" />
      <path d="M7 3.25h2" />
      <circle cx="8" cy="12.25" r="0.5" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function PlayIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 3.25 12.25 8 4.5 12.75V3.25Z" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function StopIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.25" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function MonitorIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.25" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </Svg>
  )
}

export function CameraIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.25 5.25h2.1l1-1.75h5.3l1 1.75h2.1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11.5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
      <circle cx="8" cy="8.75" r="2.25" />
    </Svg>
  )
}

export function PinIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <Svg {...props}>
      <path
        d="M5.5 2.25h5l-.6 4.1 1.85 1.9v1H8.6v4.5l-.6.75-.6-.75v-4.5H4.25v-1l1.85-1.9-.6-4.1Z"
        fill={filled ? 'currentColor' : 'none'}
      />
    </Svg>
  )
}

export function PlusIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3v10M3 8h10" />
    </Svg>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 4.25h10M6 4.25V2.75a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 .75.75v1.5M4.5 4.25l.65 8.5a1 1 0 0 0 1 .92h3.7a1 1 0 0 0 1-.92l.65-8.5" />
    </Svg>
  )
}

export function EraseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 5.5A5.25 5.25 0 1 1 2.75 8.5" />
      <path d="M2.75 2.75v2.75h2.75" />
    </Svg>
  )
}

export function EditIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.75 2.5a1.5 1.5 0 0 1 2.12 2.12L5.5 12l-2.75.75.75-2.75 7.25-7.5Z" />
    </Svg>
  )
}

export function RefreshIcon({ spinning = false, className, ...props }: IconProps & { spinning?: boolean }) {
  const merged = [className, spinning ? 'spin' : ''].filter(Boolean).join(' ')
  return (
    <Svg className={merged || undefined} {...props}>
      <path d="M13.25 8a5.25 5.25 0 1 1-1.3-3.45" />
      <path d="M13.5 2.5v2.75h-2.75" />
    </Svg>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3.25 3.25" />
    </Svg>
  )
}

export function CloseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </Svg>
  )
}

export function CopyIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5.25" y="5.25" width="8" height="8" rx="1.25" />
      <path d="M3.25 10.75H2.75a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5" />
    </Svg>
  )
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m3.25 8.5 3 3 6.5-6.75" />
    </Svg>
  )
}

export function WarningIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M7.14 2.55a1 1 0 0 1 1.72 0l5.05 8.75A1 1 0 0 1 13.05 12.8H2.95a1 1 0 0 1-.86-1.5l5.05-8.75Z" />
      <path d="M8 5.75v3.25" />
      <circle cx="8" cy="10.9" r="0.6" fill="currentColor" stroke="none" />
    </Svg>
  )
}

export function DownloadIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 2.25v7.5M5 7.25 8 10.25l3-3M2.75 12.75h10.5" />
    </Svg>
  )
}
