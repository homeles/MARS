interface LogData {
  [key: string]: any;
}

/**
 * Console logger for the client.
 *
 * It used to also POST every entry to `http://localhost:4000/log` in
 * development, but the server has never had a `/log` route, so each call was a
 * failed request (and, from any machine other than the server, a request to the
 * browser's own localhost). Logs now stay in the browser console.
 */
class Logger {
  private static instance: Logger;

  static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  info(message: string, data?: LogData) {
    if (!import.meta.env.PROD) {
      console.info(`[INFO] ${message}`, ...(data ? [data] : []));
    }
  }

  error(message: string, data?: LogData) {
    console.error(`[ERROR] ${message}`, ...(data ? [data] : []));
  }

  debug(message: string, data?: LogData) {
    if (import.meta.env.DEV) {
      console.debug(`[DEBUG] ${message}`, ...(data ? [data] : []));
    }
  }
}

export const logger = Logger.getInstance();
