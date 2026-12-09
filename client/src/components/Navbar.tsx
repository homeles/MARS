import React, { useEffect, useState } from 'react';
import { NavLink, Link, useLocation } from 'react-router-dom';
import { GraphIcon, GearIcon, MoonIcon, SunIcon, ThreeBarsIcon, XIcon, TelescopeIcon, ChecklistIcon } from '@primer/octicons-react';
import { useTheme } from '../utils/ThemeContext';
import RateLimitBadge from './RateLimitBadge';

const NAV = [
  { to: '/', label: 'Migrations', icon: ChecklistIcon, end: true },
  { to: '/reporting', label: 'Reports', icon: GraphIcon, end: false },
  { to: '/settings', label: 'Settings', icon: GearIcon, end: false },
];

const enterprise = import.meta.env.VITE_GITHUB_ENTERPRISE_NAME || '';

const Navbar: React.FC = () => {
  const { isDarkMode, toggleDarkMode } = useTheme();
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `relative inline-flex h-14 items-center gap-2 px-1 text-sm font-medium transition-colors ${
      isActive
        ? 'text-fg after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent'
        : 'text-muted hover:text-fg'
    }`;

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur supports-[backdrop-filter]:bg-surface/75">
      <div className="mx-auto flex h-14 max-w-7xl items-center gap-6 px-4 sm:px-6">
        <Link to="/" className="flex shrink-0 items-center gap-2.5" aria-label="MARS home">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-orange-500 to-rose-600 text-white shadow-sm">
            <TelescopeIcon size={16} />
          </span>
          <span className="leading-tight">
            <span className="block text-sm font-semibold tracking-tight text-fg">MARS</span>
            <span className="hidden text-[11px] text-muted sm:block">Migration Analysis &amp; Reporting</span>
          </span>
        </Link>

        <nav className="hidden items-center gap-6 md:flex" aria-label="Main">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={linkClass}>
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <RateLimitBadge />
          {enterprise && (
            <span className="hidden items-center gap-1.5 rounded-full border border-line bg-subtle px-2.5 py-1 text-xs text-muted lg:inline-flex"
              title="GitHub enterprise this instance tracks">
              <span className="h-1.5 w-1.5 rounded-full bg-success" />
              {enterprise}
            </span>
          )}
          <button
            type="button"
            onClick={toggleDarkMode}
            className="btn-ghost h-8 w-8 px-0"
            aria-label={isDarkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            title={isDarkMode ? 'Light theme' : 'Dark theme'}
          >
            {isDarkMode ? <SunIcon size={16} /> : <MoonIcon size={16} />}
          </button>
          <button
            type="button"
            className="btn-ghost h-8 w-8 px-0 md:hidden"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-label="Toggle navigation"
          >
            {open ? <XIcon size={16} /> : <ThreeBarsIcon size={16} />}
          </button>
        </div>
      </div>

      {open && (
        <nav className="border-t border-line px-4 py-2 md:hidden" aria-label="Main mobile">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium ${isActive ? 'bg-subtle text-fg' : 'text-muted'}`
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </nav>
      )}
    </header>
  );
};

export default Navbar;
