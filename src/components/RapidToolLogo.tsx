/**
 * RapidToolLogo — brand mark, adapted from Fixture's local version.
 * Uses the real 'Thuast' wordmark font (sourced from the live family apps —
 * same company's brand asset as Fixture/ShadowBox, see index.css's
 * @font-face), with the system sans stack as a graceful fallback if the
 * font ever fails to load.
 */
import { Zap } from 'lucide-react';

export interface RapidToolLogoProps {
  subscript?: string;
  size?: 'sm' | 'md' | 'lg';
  showSubscript?: boolean;
  className?: string;
}

const sizeConfig = {
  sm: { main: 'text-lg', subscript: 'text-[9px]', gap: 'gap-0', icon: 'w-[14px] h-[14px]', iconGap: 'gap-0.5' },
  md: { main: 'text-xl', subscript: 'text-[10px]', gap: 'gap-0.5', icon: 'w-4 h-4', iconGap: 'gap-1' },
  lg: { main: 'text-3xl', subscript: 'text-xs', gap: 'gap-1', icon: 'w-6 h-6', iconGap: 'gap-1' },
};

export function RapidToolLogo({
  subscript = 'nest',
  size = 'sm',
  showSubscript = true,
  className = '',
}: RapidToolLogoProps) {
  const config = sizeConfig[size];
  return (
    <div className={`flex flex-col ${config.gap} leading-none ${className}`}>
      <div className={`flex items-center ${config.iconGap}`}>
        <div className={`font-thuast ${config.main} tracking-tight`}>
          <span className="text-foreground">Rapid</span>
          <span className="text-primary">Tool</span>
        </div>
        <Zap className={`${config.icon} text-accent fill-accent flex-shrink-0`} />
      </div>
      {showSubscript && subscript && (
        <span className={`${config.subscript} text-muted-foreground tracking-widest uppercase`}>
          {subscript}
        </span>
      )}
    </div>
  );
}

export default RapidToolLogo;
