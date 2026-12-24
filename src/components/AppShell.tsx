import { useState, type ReactNode } from 'react';
import {
  Clapperboard,
  FlaskConical,
  HardDrive,
  History,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import type { AuthUser } from '../lib/api';
import type { NavSection } from '../types';

export interface NavItem {
  id: NavSection;
  label: string;
  shortLabel: string;
  icon: typeof LayoutDashboard;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Overview', shortLabel: 'Overview', icon: LayoutDashboard },
  { id: 'modes', label: 'Production Modes', shortLabel: 'Modes', icon: Clapperboard },
  { id: 'test-lab', label: 'Engine Test Lab', shortLabel: 'Test Lab', icon: FlaskConical },
  { id: 'jobs', label: 'Job Queue', shortLabel: 'Jobs', icon: ListChecks },
  { id: 'history', label: 'Render History', shortLabel: 'History', icon: History },
  { id: 'storage', label: 'Storage', shortLabel: 'Storage', icon: HardDrive },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

const MOBILE_PRIMARY_IDS: NavSection[] = ['overview', 'modes', 'test-lab', 'jobs'];

interface AppShellProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  onRefresh: () => void;
  refreshing: boolean;
  currentUser?: AuthUser | null;
  onSignOut?: () => void;
  children: ReactNode;
}

export function AppShell({
  activeSection,
  onNavigate,
  onRefresh,
  refreshing,
  currentUser,
  onSignOut,
  children,
}: AppShellProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const currentItem = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];
  const primaryMobileItems = NAV_ITEMS.filter((item) => MOBILE_PRIMARY_IDS.includes(item.id));
  const secondaryMobileItems = NAV_ITEMS.filter((item) => !MOBILE_PRIMARY_IDS.includes(item.id));
  const moreIsActive = secondaryMobileItems.some((item) => item.id === activeSection);

  const handleSelect = (section: NavSection) => {
    onNavigate(section);
    setMoreOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F1F5F9] flex flex-col lg:flex-row">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-[#0F1318] border-r border-[#202630]">
        <div className="h-14 px-5 flex items-center border-b border-[#202630]">
          <button
            type="button"
            onClick={() => handleSelect('overview')}
            className="text-base font-semibold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0 cursor-pointer"
          >
            Frameforge
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#1A212B] text-[#F8FAFC]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141920]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="px-5 py-4 border-t border-[#202630] text-xs text-[#64748B] space-y-2.5">
          {currentUser && (
            <div className="min-w-0">
              <div className="text-[#CBD5E1] font-medium truncate" title={currentUser.email}>
                {currentUser.email}
              </div>
              <div className="text-[11px] uppercase tracking-wider text-[#64748B] mt-0.5">
                {currentUser.role}
              </div>
            </div>
          )}
          <div>Free-first policy active</div>
          {onSignOut && (
            <button
              type="button"
              onClick={onSignOut}
              className="w-full min-h-[36px] px-3 py-1.5 inline-flex items-center justify-center gap-2 text-xs font-medium text-[#CBD5E1] hover:text-white bg-[#141920] hover:bg-[#1C232D] border border-[#262E3A] rounded-lg transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Sticky Top Bar (48px mobile / 56px desktop) */}
        <header className="sticky top-0 z-30 h-12 lg:h-14 bg-[#0B0D10]/95 backdrop-blur-md border-b border-[#202630] px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="lg:hidden text-sm font-semibold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0">
              Frameforge
            </span>
            <span className="lg:hidden text-[#334155]" aria-hidden="true">/</span>
            <h1 className="text-sm lg:text-base font-semibold text-[#F1F5F9] truncate">
              {currentItem.label}
            </h1>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="min-h-[36px] lg:min-h-[36px] px-3 py-1.5 inline-flex items-center gap-2 text-xs font-medium text-[#E2E8F0] bg-[#141920] hover:bg-[#1C232D] border border-[#262E3A] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </header>

        {/* Scrollable Content */}
        <main className="flex-1 w-full max-w-[1200px] mx-auto px-4 lg:px-8 py-5 lg:py-8 pb-24 lg:pb-12">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (56px height — total sticky = 104px < 15% cap) */}
      <nav
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#0F1318]/95 backdrop-blur-md border-t border-[#202630] pb-safe"
        aria-label="Mobile navigation"
      >
        <div className="grid grid-cols-5 h-14">
          {primaryMobileItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                className={`flex flex-col items-center justify-center gap-1 min-h-[44px] text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active ? 'text-[#60A5FA]' : 'text-[#94A3B8]'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>{item.shortLabel}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            className={`flex flex-col items-center justify-center gap-1 min-h-[44px] text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              moreIsActive || moreOpen ? 'text-[#60A5FA]' : 'text-[#94A3B8]'
            }`}
            aria-expanded={moreOpen}
          >
            <Menu className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Mobile Secondary Navigation Sheet */}
      {moreOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/60 backdrop-blur-xs"
          onClick={() => setMoreOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="More sections"
        >
          <div
            className="bg-[#12161C] border-t border-[#262E3A] rounded-t-2xl px-4 pt-3 pb-6 pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 bg-[#334155] rounded-full mx-auto mb-3" />
            <div className="flex items-center justify-between pb-3 mb-2 border-b border-[#202630]">
              <span className="text-sm font-semibold text-[#F1F5F9]">More sections</span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-1">
              {secondaryMobileItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    className={`w-full min-h-[48px] flex items-center gap-3 px-3 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[#1A212B] text-[#F8FAFC]'
                        : 'text-[#CBD5E1] hover:bg-[#181E26]'
                    }`}
                  >
                    <Icon className="w-5 h-5 shrink-0 text-[#94A3B8]" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
              {onSignOut && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onSignOut();
                  }}
                  className="w-full min-h-[48px] mt-2 flex items-center gap-3 px-3 rounded-lg text-sm font-medium text-[#FCA5A5] hover:bg-[#231416] border-t border-[#202630] pt-2 cursor-pointer"
                >
                  <LogOut className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Sign out{currentUser ? ` (${currentUser.email})` : ''}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
