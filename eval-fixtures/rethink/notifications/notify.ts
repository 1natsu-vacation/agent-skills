export interface NotificationRequest {
  channel: string;
  target: string;
  title: string;
  body: string;
  urgent?: boolean;
}

export interface DispatchResult {
  ok: boolean;
  channel: string;
  endpoint: string;
  payload: string;
  retries: number;
}

export function validateTarget(channel: string, target: string): boolean {
  if (channel === "email") {
    return target.includes("@") && target.includes(".");
  }
  if (channel === "slack") {
    return target.startsWith("#") && target.length > 1;
  }
  return false;
}

export function formatMessage(req: NotificationRequest): string {
  switch (req.channel) {
    case "email": {
      const prefix = req.urgent ? "[URGENT] " : "";
      return `Subject: ${prefix}${req.title}\n\n${req.body}`;
    }
    case "slack": {
      const mark = req.urgent ? ":rotating_light: " : "";
      return `${mark}*${req.title}*\n${req.body}`;
    }
    default:
      return req.body;
  }
}

export function getRetryCount(channel: string, urgent?: boolean): number {
  if (channel === "email") {
    return 3;
  }
  if (channel === "slack") {
    return urgent ? 2 : 1;
  }
  return 0;
}

export function dispatch(req: NotificationRequest): DispatchResult {
  if (!validateTarget(req.channel, req.target)) {
    return {
      ok: false,
      channel: req.channel,
      endpoint: "",
      payload: "",
      retries: 0,
    };
  }

  const payload = formatMessage(req);
  const retries = getRetryCount(req.channel, req.urgent);

  if (req.channel === "email") {
    return {
      ok: true,
      channel: "email",
      endpoint: `mailto:${req.target}`,
      payload,
      retries,
    };
  }

  if (req.channel === "slack") {
    return {
      ok: true,
      channel: "slack",
      endpoint: `slack://channel/${req.target.slice(1)}`,
      payload,
      retries,
    };
  }

  return {
    ok: false,
    channel: req.channel,
    endpoint: "",
    payload: "",
    retries: 0,
  };
}
