/** Set when the company web image is built, so this works even if the API is down. */
export const isCompanyServer = import.meta.env.VITE_COMPANY_SERVER === 'true'

export const setupWrongCode = isCompanyServer
  ? 'That setup code is wrong or has expired. You can make a new one on the server.'
  : 'That setup code is wrong or has expired. Check the terminal running pnpm start.'

export const setupNoAnswer = isCompanyServer
  ? 'Couldn’t reach Zentra. Wait a minute, then try again.'
  : "Couldn't reach the server. Check that pnpm start is still running, then try again."
