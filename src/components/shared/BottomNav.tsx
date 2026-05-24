import { Home, LayoutDashboard, List, Package, Printer, Settings, Users } from 'lucide-react';
import { cn } from '../../lib/utils';

type BottomNavProps = {
  activeTab: string;
  setActiveTab: (tab: string) => void;
};

const navItems = [
  { id: 'create', icon: Home, label: '首頁' },
  { id: 'orders', icon: List, label: '清單' },
  { id: 'customers', icon: Users, label: '顧客' },
  { id: 'machines', icon: Package, label: '機台' },
  { id: 'print', icon: Printer, label: '列印' },
  { id: 'dashboard', icon: LayoutDashboard, label: '儀表板' },
  { id: 'settings', icon: Settings, label: '設定' },
];

// App 底部主要分頁列。
export const BottomNav = ({ activeTab, setActiveTab }: BottomNavProps) => {
  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 bg-card-white border-t border-divider pb-[env(safe-area-inset-bottom)] shadow-2xl lg:hidden">
      <div className="flex items-center justify-around py-1">
        {navItems.map((item) => (
          <button
            key={item.id}
            onClick={() => setActiveTab(item.id)}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center gap-0.5 px-1 py-2 transition-all duration-300",
              activeTab === item.id ? "text-primary-blue scale-105" : "text-ink/40"
            )}
          >
            <item.icon className={cn("w-5 h-5", activeTab === item.id ? "fill-primary-blue/20" : "")} />
            <span className="text-[10px] font-bold leading-none">{item.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );
};

// 桌面版側邊導覽：讓寬螢幕保留更多內容寬度，避免底部導覽佔用視覺焦點。
export const DesktopNav = ({ activeTab, setActiveTab }: BottomNavProps) => (
  <aside className="sticky top-[82px] hidden h-[calc(100dvh-82px)] w-60 flex-shrink-0 border-r border-divider bg-background/70 px-4 py-6 backdrop-blur lg:block">
    <nav className="space-y-2">
      {navItems.map((item) => (
        <button
          key={item.id}
          onClick={() => setActiveTab(item.id)}
          className={cn(
            'flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-sm font-bold transition-all',
            activeTab === item.id
              ? 'bg-primary-blue text-white shadow-sm'
              : 'text-ink/55 hover:bg-card-white hover:text-ink'
          )}
        >
          <item.icon className={cn('h-5 w-5', activeTab === item.id ? 'text-white' : 'text-primary-blue')} />
          <span>{item.label}</span>
        </button>
      ))}
    </nav>
  </aside>
);
