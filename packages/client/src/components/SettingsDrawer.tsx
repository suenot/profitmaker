import React, { ReactNode } from 'react';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';

interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/**
 * Right-side panel for widget settings, built on the shared Radix `Sheet`
 * (#194): Escape, a backdrop click and the close button dismiss it, focus stays
 * inside while it is open and returns to the trigger afterwards. The light
 * backdrop keeps the widget being configured visible.
 */
const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  isOpen,
  onClose,
  title,
  children
}) => (
  <Sheet open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent
      data-pm-settings-drawer=""
      side="right"
      aria-describedby={undefined}
      overlayClassName="bg-black/20 backdrop-blur-sm"
      className="flex w-80 flex-col gap-0 border-terminal-border bg-terminal-bg p-0 text-terminal-text"
    >
      {/* Header; the sheet's own close button sits at its right edge */}
      <div className="h-12 shrink-0 px-4 pr-12 flex items-center bg-terminal-accent/60 border-b border-terminal-border">
        <SheetTitle className="truncate text-sm font-medium text-terminal-text">{title}</SheetTitle>
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-auto p-4">
        {children}
      </div>
    </SheetContent>
  </Sheet>
);

export default SettingsDrawer;
