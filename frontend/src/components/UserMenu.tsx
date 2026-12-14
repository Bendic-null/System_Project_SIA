import { useEffect, useRef, useState } from 'react';
import { ChevronUp, LogOut, UserRound } from 'lucide-react';
import { roleLabels, type User } from '../types/workflow';
import { initials } from '../utils/formatters';
import { cn } from './ui';

interface Props {
  user: User;
  onProfile: () => void;
  onSignOut: () => void;
  signingOut: boolean;
}

export default function UserMenu({ user, onProfile, onSignOut, signingOut }: Props) {
  const [open, setOpen] = useState(false);
  const footer = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!footer.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    window.addEventListener('popstate', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('popstate', close);
    };
  }, [open]);

  return <footer ref={footer} className="sidebar-footer relative mt-auto shrink-0 overflow-hidden border-t border-white/15 p-3">
    <button ref={trigger} type="button" aria-expanded={open} aria-controls="user-actions"
      className={cn('user_role flex w-full items-center gap-2 rounded-xl border px-2.5 py-2.5 text-left transition-all duration-200 ease-out motion-reduce:transition-none',
        open && '-translate-y-1')}
      onClick={() => setOpen(previous => !previous)}>
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-emerald-100 text-xs font-bold text-emerald-950">
        {initials(user.full_name)}
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-sm font-semibold text-[#f0fdf4]" title={user.full_name}>{user.full_name}</span>
        <span className="truncate text-xs text-[#a7f3d0]" title={roleLabels[user.role]}>{roleLabels[user.role]}</span>
      </span>
      <ChevronUp aria-hidden="true" size={16} className={cn('shrink-0 text-[#a7f3d0] transition-transform duration-200 motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
    <div id="user-actions" inert={!open} className={cn('grid gap-1 rounded-xl bg-white transition-all duration-200 ease-out motion-reduce:transition-none',
      open ? 'mt-1.5 max-h-32 translate-y-0 p-1.5 opacity-100' : 'invisible pointer-events-none max-h-0 translate-y-2 opacity-0')}>
      <button type="button" className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
        onClick={() => { setOpen(false); trigger.current?.focus(); onProfile(); }}>
        <UserRound size={16} aria-hidden="true" />Profile
      </button>
      <button type="button" disabled={signingOut} onClick={onSignOut}
        className="flex w-full items-center gap-2.5 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-100 hover:text-rose-700">
        <LogOut size={16} aria-hidden="true" />{signingOut ? 'Signing out…' : 'Sign Out'}
      </button>
    </div>
  </footer>;
}
