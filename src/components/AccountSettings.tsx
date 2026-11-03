/**
 * AccountSettings — account popup opened from the account icon at the
 * bottom of WorkflowToolbar. Ported from RapidTool-ShadowBox's
 * AccountSettings.tsx (itself ported from Fixture) for family parity;
 * raw hsl(var(--x)) inline styles converted to this app's Tailwind
 * utility-class tokens, same conversion already applied to
 * AuthGate.tsx/LoginPage.tsx (see cad-ui/CLAUDE.md's "Forbidden imports").
 */
import type { ReactNode } from 'react';
import { User, Mail, Calendar, Shield, LogOut, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';

interface AccountSettingsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLogout: () => void;
}

const getInitials = (name?: string, email?: string) => {
  if (name) return name.split(' ').map((n) => n[0]).join('').toUpperCase().slice(0, 2);
  if (email) return email.slice(0, 2).toUpperCase();
  return 'U';
};

const formatDate = (s?: string) =>
  s ? new Date(s).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : 'N/A';

function Field({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="space-y-2">
      <span className="flex items-center gap-2 text-sm font-medium text-foreground">
        {icon}
        {label}
      </span>
      <div className="w-full rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        {value || '—'}
      </div>
    </div>
  );
}

export function AccountSettings({ open, onOpenChange, onLogout }: AccountSettingsProps) {
  const user = useAuthStore((s) => s.user);

  if (!open || !user) return null;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => onOpenChange(false)} />

      <div className="relative z-10 w-full max-w-[500px] mx-4 rounded-2xl border border-border bg-card shadow-2xl p-6 max-h-[90vh] overflow-auto">
        <button
          onClick={() => onOpenChange(false)}
          title="Close"
          className="absolute top-4 right-4 w-7 h-7 flex items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        >
          <X className="w-4 h-4" />
        </button>

        <h2 className="text-2xl font-bold text-foreground">Account Settings</h2>
        <p className="text-sm text-muted-foreground mt-1">Manage your account information and preferences</p>

        {/* Profile */}
        <div className="flex items-center gap-4 mt-6">
          <div className="w-20 h-20 rounded-full flex items-center justify-center text-xl font-semibold shrink-0 bg-primary/10 text-primary">
            {getInitials(user?.name, user?.email)}
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="text-lg font-semibold text-foreground truncate">{user?.name || 'User'}</h3>
            <p className="text-sm text-muted-foreground truncate">{user?.email}</p>
            <div className="mt-1">
              {user?.emailVerified ? (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-green-600 border border-green-600 rounded-full px-2 py-0.5">
                  <CheckCircle2 className="w-3 h-3" /> Verified
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 border border-amber-600 rounded-full px-2 py-0.5">
                  <AlertCircle className="w-3 h-3" /> Unverified
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="h-px bg-border my-6" />

        {/* Profile info */}
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Profile Information</h4>
        <div className="space-y-3 mt-4">
          <Field icon={<User className="w-4 h-4" />} label="Name" value={user?.name || ''} />
          <Field icon={<Mail className="w-4 h-4" />} label="Email" value={user?.email || ''} />
        </div>

        <div className="h-px bg-border my-6" />

        {/* Account details */}
        <h4 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">Account Details</h4>
        <div className="grid grid-cols-2 gap-4 text-sm mt-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Calendar className="w-4 h-4" />
              <span>Member Since</span>
            </div>
            <p className="font-medium text-foreground">{formatDate(user?.createdAt)}</p>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-muted-foreground">
              <Shield className="w-4 h-4" />
              <span>Role</span>
            </div>
            <p className="font-medium capitalize text-foreground">{user?.role || 'User'}</p>
          </div>
        </div>

        <div className="h-px bg-border my-6" />

        <button
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-semibold text-destructive-foreground bg-destructive hover:opacity-90 transition-opacity"
        >
          <LogOut className="w-4 h-4" /> Logout
        </button>
      </div>
    </div>
  );
}

export default AccountSettings;
