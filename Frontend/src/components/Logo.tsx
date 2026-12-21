import { useTheme } from '../theme/Theme';

/** `light` is the white mark for dark surfaces. `dark` is the navy mark for light surfaces. `auto` follows the page theme. */
export function Logo({ size = 'sm', tone = 'light' }: { size?: 'sm' | 'lg'; tone?: 'light' | 'dark' | 'auto' }) {
  const { theme } = useTheme();
  const darkMark = tone === 'dark' || (tone === 'auto' && theme === 'light');
  return (
    <div className={`logo logo-${size}`} aria-label="DA AFK">
      <img className="logo-image" src={darkMark ? '/da-afk-logo-dark.png' : '/da-afk-logo.png'} alt="DA AFK" />
    </div>
  );
}
