import { Cloud, Server } from 'lucide-react'
import type { EmailProvider } from '@/libs/platform/types'

/**
 * Official SVG logos for Brevo and Resend (unchanged paths).
 * Amazon SES uses a neutral Cloud icon per AWS trademark guidelines (section 13);
 * Other SMTP uses a neutral Server icon.
 */
export function EmailProviderLogo({
  provider,
  size = 28,
}: {
  provider: EmailProvider
  size?: number
}) {
  if (provider === 'brevo') {
    return (
      <span className="em-logo" style={{ width: size, height: size }} aria-hidden="true">
        <svg width={size} height={size} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M32 16C32 24.8366 24.8366 32 16 32C7.16344 32 0 24.8366 0 16C0 7.16344 7.16344 0 16 0C24.8366 0 32 7.16344 32 16Z" fill="#0B996E" />
          <path d="M21.0024 14.5395C21.9917 13.5708 22.4552 12.4513 22.4552 11.0897C22.4552 8.27639 20.3848 6.4 17.2642 6.4H9.6V26.4H15.7803C20.478 26.4 24 23.5258 24 19.7135C24 17.6254 22.9188 15.7502 21.0024 14.5395ZM12.3813 9.00158H16.9547C18.4995 9.00158 19.5198 9.87892 19.5198 11.2101C19.5198 12.7227 18.1913 13.8726 15.4721 14.7499C13.6179 15.3242 12.784 15.8086 12.4746 16.3842L12.3813 16.385V9.00158ZM15.533 23.7984H12.3813V20.7125C12.3813 19.3509 13.5558 18.0197 15.1937 17.5049C16.6466 17.0206 17.8508 16.5363 18.8711 16.0228C20.2307 16.8101 21.0646 18.1705 21.0646 19.593C21.0646 22.0133 18.7157 23.7984 15.533 23.7984Z" fill="white" />
        </svg>
      </span>
    )
  }

  if (provider === 'resend') {
    return (
      <span className="em-logo em-logo-resend" style={{ width: size, height: size }} aria-hidden="true">
        <svg className="em-logo-light" width={size} height={size} viewBox="0 0 1800 1800" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M1000.46 450C1174.77 450 1278.43 553.669 1278.43 691.282C1278.43 828.896 1174.77 932.563 1000.46 932.563H912.382L1350 1350H1040.82L707.794 1033.48C683.944 1011.47 672.936 985.781 672.935 963.765C672.935 932.572 694.959 905.049 737.161 893.122L908.712 847.244C973.85 829.812 1018.81 779.353 1018.81 713.298C1018.8 632.567 952.745 585.78 871.095 585.78H450V450H1000.46Z" fill="black" />
        </svg>
        <svg className="em-logo-dark" width={size} height={size} viewBox="0 0 1800 1800" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M1000.46 450C1174.77 450 1278.43 553.669 1278.43 691.282C1278.43 828.896 1174.77 932.563 1000.46 932.563H912.382L1350 1350H1040.82L707.794 1033.48C683.944 1011.47 672.936 985.781 672.935 963.765C672.935 932.572 694.959 905.049 737.161 893.122L908.712 847.244C973.85 829.812 1018.81 779.353 1018.81 713.298C1018.8 632.567 952.745 585.78 871.095 585.78H450V450H1000.46Z" fill="#FDFDFD" />
        </svg>
      </span>
    )
  }

  const iconSize = Math.round(size * 0.72)
  return (
    <span className="em-logo em-logo-neutral" style={{ width: size, height: size }} aria-hidden="true">
      {provider === 'ses'
        ? <Cloud size={iconSize} strokeWidth={1.75} />
        : <Server size={iconSize} strokeWidth={1.75} />}
    </span>
  )
}
