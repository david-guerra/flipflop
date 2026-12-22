const value = process.env.COMPANION_PORT || "43167";
const port = Number(value);

if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
  throw new Error(`COMPANION_PORT must be a whole number from 1 to 65535, but it is ${value}`);
}

export const companionPort = port;
