import pino from 'pino';

const level = process.env.LOG_LEVEL ?? 'info';
const pretty = process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test';

/** Zentraler strukturierter Logger. Tokens/Secrets werden automatisch geschwärzt. */
export const logger = pino({
  level,
  redact: {
    paths: ['token', '*.token', 'accessToken', 'refreshToken', '*.accessToken', '*.refreshToken', 'headers.authorization', 'headers.cookie'],
    censor: '[geschwärzt]',
  },
  ...(pretty ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } } } : {}),
});

export function childLogger(module: string) {
  return logger.child({ module });
}
