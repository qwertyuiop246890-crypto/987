import type { User } from '../../mockAuth';

type HeaderProps = {
  user: User;
  activeTab: string;
};

// App 頂部標題列。
export const Header = ({ user: _user, activeTab }: HeaderProps) => {
  const tabNames: Record<string, string> = {
    dashboard: '儀表板',
    orders: '訂單清單',
    customers: '顧客管理',
    machines: '機台管理',
    print: '列印預覽',
    settings: '系統設定',
    create: '新增訂單'
  };

  return (
    <header className="sticky top-0 z-30 border-b border-divider bg-background/85 px-4 py-3 backdrop-blur-md sm:px-6 lg:px-8 lg:py-4">
      <div className="mx-auto flex max-w-[1680px] items-center justify-between">
        <div className="flex items-center gap-3 lg:gap-4">
        <div className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-xl lg:h-14 lg:w-14">
          <img src="/logo.png" alt="Logo" className="w-full h-full object-contain" />
        </div>
        <div>
          <h1 className="text-base font-bold leading-tight text-ink sm:text-lg lg:text-2xl">CuiBo 扭蛋管理系統</h1>
          <p className="text-[11px] font-medium uppercase tracking-wider text-ink/50 sm:text-xs">{tabNames[activeTab]}</p>
        </div>
        </div>
      </div>
    </header>
  );
};
