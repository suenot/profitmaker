import React, { useRef, useState, useCallback } from 'react';
import { X, Maximize2, Minimize2, Settings, Minus } from 'lucide-react';
import { useDashboardStore } from '@/store/dashboardStore';
import { cn } from '@/lib/utils';
import GroupColorSelector from './ui/GroupColorSelector';
import InstrumentHeaderControl from './ui/InstrumentHeaderControl';
import { useGroupStore } from '@/store/groupStore';
import { useSettingsDrawerStore } from '@/store/settingsDrawerStore';
import { useWidgetRegistry } from '@/modules/registry';
import { dragTo, frameStyle, grabOffset, resizeTo, snapTargets, workArea, type Area, type ResizeDirection } from '@profitmaker/wm-core';

interface WidgetSimpleProps {
  id: string;
  title: string; // deprecated
  defaultTitle: string;
  userTitle?: string;
  children: React.ReactNode;
  position: { x: number; y: number };
  size: { width: number; height: number };
  zIndex: number;
  isActive: boolean;
  groupId?: string;
  widgetType?: string; // widget type for determining trading pair
  showGroupSelector?: boolean; // optional display of group selector circle
  headerActions?: React.ReactNode; // optional additional actions in header
  onRemove: () => void;
}

// Area widgets are kept in: the work area they are positioned in (<main>,
// the widget's parent), not the browser window (#229). Without a parent (not
// mounted yet) the window stands in.
const areaOf = (el: HTMLElement | null): Area =>
  el?.parentElement ? workArea(el.parentElement) : { width: window.innerWidth, height: window.innerHeight, top: 0 };

const WidgetSimple: React.FC<WidgetSimpleProps> = ({
  id,
  title, // deprecated
  defaultTitle,
  userTitle,
  children,
  position,
  size,
  zIndex,
  isActive,
  groupId,
  widgetType,
  showGroupSelector = true, // default to true for backward compatibility
  headerActions,
  onRemove
}) => {
  const widgetRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [resizeDirection, setResizeDirection] = useState<ResizeDirection | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [resizeStartData, setResizeStartData] = useState<{
    position: { x: number; y: number };
    size: { width: number; height: number };
    mousePos: { x: number; y: number };
  } | null>(null);
  const [preMaximizeState, setPreMaximizeState] = useState<{
    position: { x: number; y: number };
    size: { width: number; height: number };
  } | null>(null);

  
  // State for title editing
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitleValue, setEditTitleValue] = useState('');
  
  // Local state for real-time updates during drag/resize
  const [currentPosition, setCurrentPosition] = useState(position);
  const [currentSize, setCurrentSize] = useState(size);
  
  const getWidgetDefinition = useWidgetRegistry(s => s.getDefinition);
  const moveWidget = useDashboardStore(s => s.moveWidget);
  const resizeWidget = useDashboardStore(s => s.resizeWidget);
  const bringWidgetToFront = useDashboardStore(s => s.bringWidgetToFront);
  const updateWidgetTitle = useDashboardStore(s => s.updateWidgetTitle);
  const updateWidget = useDashboardStore(s => s.updateWidget);
  const toggleWidgetMinimized = useDashboardStore(s => s.toggleWidgetMinimized);
  const activeDashboardId = useDashboardStore(s => s.activeDashboardId);
  const dashboards = useDashboardStore(s => s.dashboards);
  
  // Group store
  const getGroupById = useGroupStore(s => s.getGroupById);
  
  // Settings drawer store
  const openSettingsDrawer = useSettingsDrawerStore(s => s.openDrawer);

  // Get other widgets for snapping
  const activeDashboard = dashboards.find(d => d.id === activeDashboardId);
  const snapRects = snapTargets(activeDashboard?.widgets ?? [], id);

  // Check if widget is collapsed
  const isCollapsed = activeDashboard?.widgets.find(w => w.id === id)?.isMinimized || false;



  // Update local state when props change (from store)
  React.useEffect(() => {
    setCurrentPosition(position);
  }, [position.x, position.y]);

  React.useEffect(() => {
    setCurrentSize(size);
  }, [size.width, size.height]);

  // Functions for title editing
  const handleTitleDoubleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsEditingTitle(true);
    setEditTitleValue(userTitle || defaultTitle);
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setEditTitleValue(e.target.value);
  };

  const handleTitleSubmit = () => {
    if (activeDashboardId) {
      updateWidgetTitle(activeDashboardId, id, editTitleValue);
    }
    setIsEditingTitle(false);
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleTitleSubmit();
    } else if (e.key === 'Escape') {
      setIsEditingTitle(false);
      setEditTitleValue(userTitle || defaultTitle);
    }
  };

  const handleTitleBlur = () => {
    handleTitleSubmit();
  };

  // Removed getDefaultTradingInstrument function since we no longer auto-assign trading pairs

  // Function to update widget group
  const handleGroupChange = (newGroupId: string | undefined) => {
    if (activeDashboardId) {
      updateWidget(activeDashboardId, id, { groupId: newGroupId });
      
      // NOTE: Removed automatic instrument assignment to preserve user choices
      // Groups should retain their existing instrument settings when selected
      // Users should explicitly choose instruments through the search interface
    }
  };

  // Auto focus on input when editing
  React.useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  // Handle maximize/minimize toggle
  const handleMaximizeToggle = useCallback(() => {
    if (isMaximized) {
      // Restore previous state
      if (preMaximizeState) {
        setCurrentPosition(preMaximizeState.position);
        setCurrentSize(preMaximizeState.size);
        if (activeDashboardId) {
          moveWidget(activeDashboardId, id, preMaximizeState.position.x, preMaximizeState.position.y);
          resizeWidget(activeDashboardId, id, preMaximizeState.size.width, preMaximizeState.size.height);
        }
      }
      setPreMaximizeState(null);
      setIsMaximized(false);
    } else {
      // Save current state and maximize
      setPreMaximizeState({
        position: currentPosition,
        size: currentSize
      });
      setIsMaximized(true);
    }
  }, [isMaximized, preMaximizeState, currentPosition, currentSize, activeDashboardId, moveWidget, resizeWidget, id]);

  // Handle widget click to bring to front
  const handleWidgetClick = useCallback(() => {
    if (activeDashboardId && !isMaximized) {
      bringWidgetToFront(activeDashboardId, id);
    }
  }, [activeDashboardId, id, bringWidgetToFront, isMaximized]);

  // Handle drag with useCallback to prevent recreation
  const handleDrag = useCallback((e: MouseEvent) => {
    if (isDragging) {
      // Position relative to the initial click, kept inside screen boundaries, then snapped
      const snapped = dragTo({ x: e.clientX, y: e.clientY }, dragOffset, currentSize, snapRects, areaOf(widgetRef.current));
      
      // Update local state immediately for smooth visual feedback
      setCurrentPosition({ x: snapped.x, y: snapped.y });
    }
  }, [isDragging, dragOffset, currentSize, snapRects]);

  // Handle drag end with useCallback
  const handleDragEnd = useCallback(() => {
    if (isDragging && activeDashboardId) {
      // Save final position to store
      moveWidget(activeDashboardId, id, currentPosition.x, currentPosition.y);
    }
    setIsDragging(false);
  }, [isDragging, activeDashboardId, moveWidget, id, currentPosition]);

  // Handle resize with useCallback - ENHANCED for all directions
  const handleResize = useCallback((e: MouseEvent) => {
    if (isResizing && resizeStartData && resizeDirection) {
      // New size from the resize direction (min 250x150); the position is then
      // kept inside the bounds and snapped
      const next = resizeTo(
        { ...resizeStartData.position, ...resizeStartData.size },
        resizeStartData.mousePos,
        { x: e.clientX, y: e.clientY },
        resizeDirection,
        snapRects,
        areaOf(widgetRef.current),
      );
      
      // Update local state immediately for smooth visual feedback
      setCurrentPosition({ x: next.x, y: next.y });
      setCurrentSize({ width: next.width, height: next.height });
    }
  }, [isResizing, resizeStartData, resizeDirection, snapRects]);

  // Handle resize end with useCallback
  const handleResizeEnd = useCallback(() => {
    if (isResizing && activeDashboardId) {
      // Save final position and size to store
      moveWidget(activeDashboardId, id, currentPosition.x, currentPosition.y);
      resizeWidget(activeDashboardId, id, currentSize.width, currentSize.height);
    }
    setIsResizing(false);
    setResizeDirection(null);
    setResizeStartData(null);
  }, [isResizing, activeDashboardId, moveWidget, resizeWidget, id, currentPosition, currentSize]);

  // Handle drag start - FIXED LOGIC
  const handleDragStart = (e: React.MouseEvent) => {
    // Bring widget to front when starting drag
    if (activeDashboardId) {
      bringWidgetToFront(activeDashboardId, id);
    }
    
    // Save offset relative to current widget position in viewport
    setDragOffset(grabOffset({ x: e.clientX, y: e.clientY }, currentPosition));
    setIsDragging(true);
  };

  // Handle resize start - ENHANCED for multiple directions
  const handleResizeStart = (e: React.MouseEvent, direction: ResizeDirection) => {
    e.preventDefault();
    e.stopPropagation();
    
    // Bring widget to front when starting resize
    if (activeDashboardId) {
      bringWidgetToFront(activeDashboardId, id);
    }
    
    setIsResizing(true);
    setResizeDirection(direction);
    setResizeStartData({
      position: currentPosition,
      size: currentSize,
      mousePos: { x: e.clientX, y: e.clientY }
    });
  };

  // Mouse event listeners for dragging
  React.useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleDrag);
      document.addEventListener('mouseup', handleDragEnd);
      return () => {
        document.removeEventListener('mousemove', handleDrag);
        document.removeEventListener('mouseup', handleDragEnd);
      };
    }
  }, [isDragging, handleDrag, handleDragEnd]);

  // Mouse event listeners for resizing
  React.useEffect(() => {
    if (isResizing) {
      document.addEventListener('mousemove', handleResize);
      document.addEventListener('mouseup', handleResizeEnd);
      return () => {
        document.removeEventListener('mousemove', handleResize);
        document.removeEventListener('mouseup', handleResizeEnd);
      };
    }
  }, [isResizing, handleResize, handleResizeEnd]);

  // Handle collapse toggle
  const handleCollapseToggle = useCallback(() => {
    if (!activeDashboardId) return;
    
    // Let the store handle all the logic for saving/restoring position
    toggleWidgetMinimized(activeDashboardId, id);
  }, [activeDashboardId, id, toggleWidgetMinimized]);

  // Handle settings button click
  const handleSettingsClick = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    
    if (widgetType) {
      openSettingsDrawer(id, widgetType, userTitle || defaultTitle, groupId);
    }
  }, [id, widgetType, userTitle, defaultTitle, groupId, openSettingsDrawer]);

  // Check if widget has settings available (registry-driven: a widget has a
  // settings button iff its definition provides a Settings panel).
  const hasSettings = Boolean(widgetType && getWidgetDefinition(widgetType)?.Settings);

  // Check if group has complete instrument data to hide widget title
  const selectedGroup = groupId ? getGroupById(groupId) : undefined;
  const hasCompleteInstrument = selectedGroup && 
    selectedGroup.account && 
    selectedGroup.exchange && 
    selectedGroup.market && 
    selectedGroup.tradingPair;
  const shouldHideTitle = hasCompleteInstrument;

  // Check if selected group is transparent
  const isTransparentGroup = !selectedGroup || selectedGroup?.color === 'transparent';

  return (
    <div
      ref={widgetRef}
      data-pm-widget={id}
      data-pm-widget-type={widgetType}
      data-pm-state={isMaximized ? 'maximized' : isCollapsed ? 'collapsed' : 'normal'}
      className={cn(
        "widget-container animate-fade-in border border-terminal-border",
        isActive && "ring-1 ring-blue-500",
        isMaximized && "border-0",
        isCollapsed && "overflow-hidden"
      )}
      style={frameStyle(
        { x: currentPosition.x, y: currentPosition.y, width: currentSize.width, height: currentSize.height },
        zIndex,
        { maximized: isMaximized, collapsed: isCollapsed },
      )}
      onClick={handleWidgetClick}
    >
      <div 
        className={cn(
          "widget-header px-3 flex items-center justify-between",
          isTransparentGroup && "is-transparent",
          !isMaximized && !isCollapsed && "cursor-move"
        )}
        data-pm-part="header"
        onMouseDown={(!isMaximized && !isCollapsed) ? handleDragStart : undefined}
      >
        <div className="flex items-center flex-1 min-w-0 space-x-2">
          {!isCollapsed && showGroupSelector && (
            <div className="flex items-center space-x-2 flex-shrink-0">
              <GroupColorSelector
                selectedGroupId={groupId}
                onGroupSelect={handleGroupChange}
                className="flex-shrink-0"
              />
              <InstrumentHeaderControl
                selectedGroupId={groupId}
                className="flex-shrink-0"
              />
            </div>
          )}
          {!shouldHideTitle && (
            <div className="flex-1 min-w-0">
              {isEditingTitle ? (
                <input
                  ref={titleInputRef}
                  data-pm-part="title-input"
                  type="text"
                  value={editTitleValue}
                  onChange={handleTitleChange}
                  onKeyDown={handleTitleKeyDown}
                  onBlur={handleTitleBlur}
                  className="widget-title text-xs font-medium bg-transparent border-none outline-none w-full min-w-0"
                  style={{ margin: 0, padding: 0 }}
                />
              ) : (
                <h3 
                  className="widget-title text-xs font-medium truncate cursor-pointer"
                  data-pm-part="title"
                  onDoubleClick={handleTitleDoubleClick}
                  title="Double click to edit"
                >
                  {userTitle || defaultTitle}
                </h3>
              )}
            </div>
          )}
        </div>
        <div className="flex items-center space-x-1">
          {!isCollapsed && headerActions}
          {!isCollapsed && hasSettings && (
            <button 
              className="p-1 rounded-sm hover:bg-terminal-widget/50 transition-colors"
              data-pm-part="settings"
              onClick={handleSettingsClick}
              title="Widget Settings"
            >
              <Settings size={14} className="widget-icon transition-colors" />
            </button>
          )}
          <button 
            className="p-1 rounded-sm hover:bg-terminal-widget/50 transition-colors"
            data-pm-part="collapse"
            onClick={handleCollapseToggle}
            title={isCollapsed ? "Expand widget" : "Collapse widget"}
          >
            <Minus size={14} className="widget-icon transition-colors" />
          </button>
          {!isCollapsed && (
            <button 
              className="p-1 rounded-sm hover:bg-terminal-widget/50 transition-colors"
              data-pm-part="maximize"
              onClick={handleMaximizeToggle}
            >
              {isMaximized ? (
                <Minimize2 size={14} className="widget-icon transition-colors" />
              ) : (
                <Maximize2 size={14} className="widget-icon transition-colors" />
              )}
            </button>
          )}
          <button 
            className="widget-icon p-1 rounded-sm hover:bg-terminal-widget/50 hover:!text-terminal-negative transition-colors"
            data-pm-part="close"
            onClick={onRemove}
          >
            <X size={14} />
          </button>
        </div>
      </div>
      
      {!isCollapsed && (
        <div className={cn(
          "widget-body overflow-auto bg-terminal-bg",
          widgetType !== 'chart' && widgetType !== 'trades' && 'is-padded'
        )} data-pm-part="body">
          {children}
        </div>
      )}
      
      {/* Enhanced Resize handles - 8 directions */}
      {!isMaximized && !isCollapsed && (
        <>
          {/* Corner handles */}
          <div 
            className="absolute top-0 left-0 w-3 h-3 cursor-nw-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/30"
            data-pm-resize="nw"
            onMouseDown={(e) => handleResizeStart(e, 'nw')}
          />
          <div 
            className="absolute top-0 right-0 w-3 h-3 cursor-ne-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/30"
            data-pm-resize="ne"
            onMouseDown={(e) => handleResizeStart(e, 'ne')}
          />
          <div 
            className="absolute bottom-0 left-0 w-3 h-3 cursor-sw-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/30"
            data-pm-resize="sw"
            onMouseDown={(e) => handleResizeStart(e, 'sw')}
          />
          <div 
            className="absolute bottom-0 right-0 w-3 h-3 cursor-se-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/30"
            data-pm-resize="se"
            onMouseDown={(e) => handleResizeStart(e, 'se')}
          />
          
          {/* Edge handles */}
          <div 
            className="absolute top-0 left-3 right-3 h-1 cursor-n-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/20"
            data-pm-resize="n"
            onMouseDown={(e) => handleResizeStart(e, 'n')}
          />
          <div 
            className="absolute bottom-0 left-3 right-3 h-1 cursor-s-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/20"
            data-pm-resize="s"
            onMouseDown={(e) => handleResizeStart(e, 's')}
          />
          <div 
            className="absolute top-3 bottom-3 left-0 w-1 cursor-w-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/20"
            data-pm-resize="w"
            onMouseDown={(e) => handleResizeStart(e, 'w')}
          />
          <div 
            className="absolute top-3 bottom-3 right-0 w-1 cursor-e-resize opacity-0 hover:opacity-50 transition-opacity bg-terminal-muted/20"
            data-pm-resize="e"
            onMouseDown={(e) => handleResizeStart(e, 'e')}
          />
        </>
      )}
    </div>
  );
};

export default WidgetSimple; 