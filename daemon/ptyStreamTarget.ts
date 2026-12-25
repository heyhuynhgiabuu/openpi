import type { PtyAttachment, PtyBroker } from './ptyHostProtocol'
import type { ManagedPty } from './ptyManager'

export interface PtyStreamTarget {
  write(data: string): void
  resize(cols: number, rows: number): void
  pause(): void
  resume(): void
  onData(listener: (data: string) => void): () => void
  onExit(listener: (code: number) => void): () => void
  closeOnDisconnect(): void
  killExplicit(): void
}

export function wrapManagedPtyTarget(proc: ManagedPty): PtyStreamTarget {
  return {
    write: (d) => proc.write(d),
    resize: (c, r) => proc.resize(c, r),
    pause: () => proc.pause(),
    resume: () => proc.resume(),
    onData: (cb) => proc.onData(cb),
    onExit: (cb) => proc.onExit(cb),
    closeOnDisconnect: () => proc.kill(),
    killExplicit: () => proc.kill(),
  }
}

export function wrapAttachmentPtyTarget(att: PtyAttachment, broker?: PtyBroker): PtyStreamTarget {
  return {
    write: (d) => att.write(d),
    resize: (c, r) => att.resize(c, r),
    pause: () => att.pause(),
    resume: () => att.resume(),
    onData: (cb) => att.onData(cb),
    onExit: (cb) => att.onExit(cb),
    closeOnDisconnect: () => att.detach(),
    killExplicit: () => {
      att.detach()
      if (broker) void broker.kill(att.ptyId).catch(() => undefined)
    },
  }
}
