import { createClient } from "@getmikan/sdk";

const integer = (value) => ({ Int64: value ?? 0, Valid: value != null });
const unix = (value) => (value ? Math.floor(Date.parse(value) / 1000) : null);

function user(row) {
  return {
    SDKLink: row.sub_url || "",
    SDKOwner: row.telegram?.id || 0,
    ID: row.id,
    Name: row.name,
    Status: row.state,
    TariffID: integer(row.tariff_id),
    ExpiresAt: integer(unix(row.expires_at)),
    TrafficLimit: integer(row.traffic_limit),
    DeviceLimit: integer(row.device_limit),
    DeviceMode: row.device_mode,
    UsedUp: row.used_up,
    UsedDown: row.used_down,
    TotalUp: row.total_up,
    TotalDown: row.total_down,
    BillingDay: integer(row.billing_day),
    ResetStrategy: row.reset_strategy,
    Source: row.source,
    SDKResetsAt: unix(row.resets_at),
    SpeedLimit: integer(row.speed_limit),
    CreatedAt: unix(row.created_at),
    OnlineAt: integer(unix(row.online_at)),
  };
}

export function panel(baseUrl, apiKey, fetchImpl = fetch) {
  const client = createClient({
    baseUrl,
    apiKey,
    fetch: (req) => fetchImpl(new Request(req, { redirect: "error" })),
  });
  const get = async (path, params = {}) => {
    const { data, response } = await client.GET(path, { params });
    if (!response.ok)
      throw Object.assign(new Error("SDK HTTP " + response.status), {
        status: response.status,
      });
    return data;
  };
  const cache = new Map();
  async function cached(path) {
    const entry = cache.get(path);
    if (entry && entry.until > Date.now()) return entry.value;
    const value = get(path);
    cache.set(path, { value, until: Date.now() + 15000 });
    try {
      return await value;
    } catch (error) {
      cache.delete(path);
      throw error;
    }
  }
  const one = (id) => get("/users/{id}", { path: { id } });
  const devices = (id) => get("/users/{id}/bound-devices", { path: { id } });
  const plans = () => cached("/tariffs");
  function subscription(u, tariffs) {
    return {
      id: u.id,
      name: u.name,
      state: u.state,
      tariff_id: u.tariff_id,
      tariff_name: tariffs.find((t) => t.id === u.tariff_id)?.name ?? "",
      expires_at: u.expires_at,
      tg_id: u.telegram?.id ?? null,
    };
  }
  return {
    async list(offset, limit) {
      // The list omits the Telegram owner. Read the cards in bounded batches.
      const page = await get("/users", { query: { offset, limit } });
      const tariffs = await plans();
      const users = [];
      for (let i = 0; i < page.items.length; i += 6) {
        const batch = await Promise.all(
          page.items.slice(i, i + 6).map(async (item) => {
            try {
              return subscription(await one(item.id), tariffs);
            } catch (err) {
              if (err.status !== 404) throw err;
              return null;
            }
          }),
        );
        users.push(...batch.filter(Boolean));
      }
      const next = offset + page.items.length;
      return {
        users,
        next: page.items.length && next < page.total ? next : null,
      };
    },
    async tariffNames() {
      return (await plans()).map((tariff) => tariff.name);
    },
    async subscription(id) {
      return subscription(await one(id), await plans());
    },
    async rpc(method, args) {
      const [id] = args;
      switch (method) {
        case "Config":
          return (await cached("/telegram")).config;
        case "MiniAppURL":
          return (await cached("/telegram")).mini_app_url || "";
        case "Brand":
          return (await cached("/settings")).brand || "";
        case "SupportURL":
          return (await cached("/settings")).support_url || "";
        case "DeviceBinding":
          return !!(await cached("/settings")).device_binding;
        case "User":
          return user(await one(id));
        case "SubURL":
          return (await one(id.ID)).sub_url || "";
        case "GrantsLeft":
          return (await one(id)).traffic_extra || 0;
        case "DeviceCount":
          return (await one(id)).bound_devices || 0;
        case "Devices":
          return (await devices(id)).map((d) => ({
            ID: d.id,
            UserID: id,
            Name: d.name,
            Hwid: d.hwid,
            Os: d.os,
            OsVersion: d.os_version,
            App: d.app,
            Model: d.model,
            LastIp: d.last_ip,
            LastSeen: unix(d.last_seen),
            CreatedAt: unix(d.created_at),
          }));
        case "DeviceTraffic":
          return Object.fromEntries(
            (await devices(id)).map((d) => [
              d.id,
              d.traffic_up + d.traffic_down,
            ]),
          );
        case "Pools":
          return (await get("/users/{id}/pools", { path: { id } }))
            .filter((p) => p.traffic_limit != null)
            .map((p) => ({
              Name: p.name,
              Used: p.used_up + p.used_down,
              Limit: p.traffic_limit,
              Extra: p.extra,
              Exhausted: p.exhausted,
            }));
        case "Tariff": {
          const t = (await plans()).find((t) => t.id === id);
          if (!t)
            throw Object.assign(new Error("unknown tariff"), { status: 404 });
          return {
            ID: t.id,
            Name: t.name,
            DurationDays: t.duration_days,
            DeviceLimit: integer(t.device_limit),
            TrafficLimit: integer(t.traffic_limit),
            PriceStars: integer(t.price_stars),
            PriceRub: integer(t.price_rub),
            Description: t.description,
            PriceLabel: t.price_label,
            OnSale: Number(t.on_sale ?? false),
            Sort: t.sort,
            SpeedLimit: integer(t.speed_limit),
            BillingDay: integer(t.billing_day),
            DeviceMode: t.device_mode,
            ResetStrategy: t.reset_strategy,
          };
        }
        default:
          throw Object.assign(new Error("unknown SDK operation"), {
            status: 404,
          });
      }
    },
  };
}
