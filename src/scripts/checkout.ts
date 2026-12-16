/**
 * 360Pay checkout: buyer form → payment code → bank picker → polling until the order is paid.
 *
 * PostHog funnel (track() from analytics.ts). No name, email, payment code, ticket code or recovery
 * token is ever sent: only states, reasons and the bank picked.
 *  checkout_viewed         the card scrolled into view {via: url|cta|scroll, cta, resumed}
 *  checkout_availability   the catalog answered {state: open|disabled|sold_out|seats_held|error}
 *  checkout_started        first input in the form
 *  checkout_submitted      "Comprar entrada" pressed {role, retry}
 *  checkout_invalid        the server rejected a field {reason}
 *  checkout_failed         anything else stopped the order {reason}
 *  checkout_abandoned      left after starting, before a code was issued (beacon) {last_field, fields_filled, last_error, seconds}
 *  checkout_code_issued    the payment code is on screen {status, code_email, retry}
 *  checkout_resumed        a reload brought back an order kept in this tab {status}
 *  checkout_status         the order moved to pending_confirmation or voided {status, previous}
 *  checkout_bank_selected  a bank or wallet was picked {bank, mode}
 *  checkout_bank_opened    "Abrir <banco>" clicked {bank}
 *  checkout_code_copied    the copy button {result: copied|manual}
 *  checkout_paid           the order turned paid, once per order in this tab {seen_live, email}
 *  checkout_ticket_email   the ticket email finished {status: sent|failed}
 */
import { paymentOptions, selectedPaymentOption, paymentQR } from '../lib/payment-links';
import { track } from './analytics';

interface Turnstile {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  getResponse(widget: string): string | undefined;
  reset(widget: string): void;
}
declare global { interface Window { turnstile?: Turnstile } }

interface Order {
  ticket: string;
  amount: number;
  currency: 'PEN';
  status: 'creating' | 'active' | 'pending_confirmation' | 'paid' | 'voided';
  payment_coupon_code: string | null;
  payment_url: string | null;
  bank_deeplinks?: Record<string, string | null>;
  // Unpaid orders with a code: whether the code was also emailed.
  code_email?: 'off' | 'sending' | 'sent' | 'failed';
  // Paid orders only.
  ticket_code?: string | null;
  attendee?: { name: string; email: string };
  email?: 'off' | 'sending' | 'sent' | 'failed';
}

const root = document.querySelector<HTMLElement>('[data-checkout]');
if (root) {
  const el = <T extends HTMLElement = HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const form = el<HTMLFormElement>('[data-checkout-form]');
  const fields = el<HTMLFieldSetElement>('[data-fields]');
  const error = el('[data-payment-error]');
  const result = el('[data-payment-result]');
  const confirmation = el('[data-payment-confirmed]');
  const availability = el('[data-availability]');
  const create = el<HTMLButtonElement>('[data-create]');
  const STORAGE = 'fcp-360pay-order-v1';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  // Session storage lets this tab resume a reload. The recovery token never goes into URLs or analytics.
  let token = '';
  try { token = sessionStorage.getItem(STORAGE) ?? ''; } catch { /* private mode */ }
  if (!UUID.test(token)) token = '';
  let lockedBuyer: Record<string, string | boolean> | null = null;
  let active: Order | null = null;
  let busy = false;
  let enabled = false;
  let lastRefresh = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let awaitingPayment = Boolean(token);
  let failures = 0;
  let qrTarget: string | null = null;
  let selectedBankId: string | null = null;
  try { selectedBankId = sessionStorage.getItem(`${STORAGE}-bank`); } catch { /* private mode */ }
  const messages: Record<string, string> = {
    name: 'Escribe tu nombre y apellidos, como en tu DNI. Usa letras, espacios, puntos o guiones.',
    email: 'Escribe un correo válido.',
    document: 'Revisa tu DNI: 8 números. Si no tienes, usa tu carné de extranjería o pasaporte.',
    role: 'Elige la opción que mejor te describe.',
    consent: 'Acepta el uso de tus datos para gestionar tu entrada.',
    ticket: 'Actualiza la página para generar el código de tu entrada.',
    disabled: 'La venta todavía no está disponible. Vuelve a intentarlo más tarde.',
    rate_limited: 'Has realizado varios intentos. Espera unos minutos y vuelve a consultar.',
    order_conflict: 'Este intento ya tiene otros datos. Recarga la página para recuperar la orden original.',
    provider_conflict: 'No pudimos emitir el código. Conservamos tu intento; consulta con la organización antes de iniciar otro.',
    provider_unavailable: 'El servicio de pagos no está disponible. Intenta otra vez: conservamos el mismo intento.',
    code_unavailable: 'No pudimos reservar tu código. Intenta otra vez en un momento.',
    not_found: 'No encontramos una orden guardada para este intento.',
    verification: 'No pudimos verificar que eres una persona. Espera unos segundos y vuelve a intentarlo.',
    verification_pending: 'Estamos verificando tu navegador. Espera unos segundos y vuelve a intentarlo.',
    verification_unavailable: 'No pudimos verificar tu navegador. Intenta otra vez en un momento.',
    email_limit: 'Ya tienes varios códigos pendientes con este correo. Paga uno de ellos o vuelve a intentarlo en 30 minutos.',
    sold_out: 'Las entradas se agotaron. ¡Gracias por tu interés!',
    seats_held: 'Todos los cupos están reservados por pagos en curso. Vuelve a intentarlo en unos minutos.',
  };
  // Funnel state for PostHog (see the header). Flags kept per tab so a reload doesn't count an order twice.
  const flag = (key: string) => { try { return sessionStorage.getItem(`${STORAGE}-${key}`) === '1'; } catch { return false; } };
  const setFlag = (key: string) => { try { sessionStorage.setItem(`${STORAGE}-${key}`, '1'); } catch { /* counted once per page instead */ } };
  const FIELDS = ['name', 'email', 'document', 'role', 'consent'];
  const FIELD_ERRORS = ['name', 'email', 'document', 'role', 'consent', 'ticket'];
  let started = false;
  let startedAt = 0;
  let lastField = '';
  let lastError = '';
  let abandoned = false;
  let paidTracked = flag('paid');
  let emailTracked = flag('email');
  let via = /^#(entradas|registro)$/.test(location.hash) ? 'url' : 'scroll';
  let cta: string | undefined;
  document.addEventListener('click', (e) => {
    const a = (e.target as Element | null)?.closest<HTMLAnchorElement>('a[href="#entradas"], a[href="#registro"]');
    if (a) { via = 'cta'; cta = a.dataset.evLabel; }
  });
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((x) => x.isIntersecting)) return;
      io.disconnect();
      track('checkout_viewed', { via, cta, resumed: Boolean(token) });
    }, { threshold: 0.25 });
    io.observe(root);
  }
  form.addEventListener('input', (e) => {
    const name = (e.target as HTMLInputElement).name;
    if (FIELDS.includes(name)) lastField = name;
    if (!started) { started = true; startedAt = performance.now(); track('checkout_started'); }
  }, { passive: true });
  // Leaving after starting, before a code exists. Sent once, by beacon so it survives the page closing.
  const leave = () => {
    if (!started || active || busy || abandoned) return;
    abandoned = true;
    const data = new FormData(form);
    track('checkout_abandoned', {
      last_field: lastField || undefined,
      fields_filled: FIELDS.filter((f) => String(data.get(f) ?? '').trim()).length,
      last_error: lastError || undefined,
      seconds: Math.round((performance.now() - startedAt) / 1000),
    }, { transport: 'sendBeacon' });
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leave(); });
  window.addEventListener('pagehide', leave);
  const fail = (code: string) => {
    lastError = code;
    track(FIELD_ERRORS.includes(code) ? 'checkout_invalid' : 'checkout_failed', { reason: code });
  };
  const trackOrder = (order: Order, previous: Order | null) => {
    if (order.status === 'paid') {
      if (!paidTracked) {
        paidTracked = true;
        setFlag('paid');
        track('checkout_paid', { seen_live: Boolean(previous && previous.status !== 'paid'), email: order.email });
      }
      if (!emailTracked && (order.email === 'sent' || order.email === 'failed')) {
        emailTracked = true;
        setFlag('email');
        track('checkout_ticket_email', { status: order.email });
      }
      return;
    }
    if (previous && previous.status !== order.status && (order.status === 'pending_confirmation' || order.status === 'voided')) {
      track('checkout_status', { status: order.status, previous: previous.status });
    }
  };

  // Cloudflare Turnstile loads on the first interaction with the form, so it never weighs on the page load.
  let siteKey = '';
  let widget: string | undefined;
  let human = '';
  const verify = () => {
    if (!siteKey || widget !== undefined || document.querySelector('script[data-turnstile-api]')) return;
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.dataset.turnstileApi = '';
    script.addEventListener('load', () => {
      widget = window.turnstile?.render(el('[data-turnstile]'), {
        sitekey: siteKey, action: 'checkout', appearance: 'interaction-only', size: 'flexible', language: 'es',
        callback: (value: string) => { human = value; },
        'expired-callback': () => { human = ''; },
        'error-callback': () => { human = ''; },
      });
    });
    document.head.append(script);
  };
  const resetVerification = () => {
    human = '';
    if (widget !== undefined) window.turnstile?.reset(widget);
  };
  form.addEventListener('focusin', verify);
  form.addEventListener('pointerdown', verify);
  const showError = (code: string) => { error.textContent = messages[code] ?? 'No pudimos conectar con el servicio. Intenta otra vez: conservaremos el mismo cobro.'; };
  const api = async (method: string, body?: Record<string, string | boolean | undefined>) => {
    const response = await fetch('/api/payments/order', {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error ?? 'server');
    return data.order as Order;
  };

  const schedule = () => {
    clearTimeout(timer);
    if (!awaitingPayment || !token || document.hidden || !navigator.onLine) return;
    if (active?.status === 'voided' || (active?.status === 'paid' && active.email !== 'sending')) return;
    // Keep waiting automatically; transient outages back off to at most one check per minute.
    timer = setTimeout(() => void check(), 15000 * 2 ** Math.min(failures, 2));
  };
  const text = (selector: string, value: string) => {
    const target = el(selector);
    if (target.textContent !== value) target.textContent = value;
  };
  const renderBanks = (order: Order) => {
    const options = paymentOptions(order);
    const selected = selectedPaymentOption(options, selectedBankId);
    selectedBankId = selected?.id ?? null;
    root.querySelectorAll<HTMLInputElement>('[name="payment_bank"]').forEach((input) => {
      const available = options.some((option) => option.id === input.value);
      input.disabled = !available;
      input.checked = input.value === selectedBankId;
      input.closest<HTMLElement>('[data-bank-option]')!.hidden = !available;
    });
    el('[data-bank-picker]').hidden = options.length === 0;
    el('[data-selected-bank]').hidden = !selected;
    el('[data-bank-unavailable]').hidden = options.length > 0;
    if (!selected) return;
    const link = el<HTMLAnchorElement>('[data-bank-open]');
    const guided = selected.mode === 'steps';
    el('[data-bank-digital]').hidden = guided || !selected.url;
    el('[data-bank-manual]').hidden = !guided;
    root.querySelectorAll<HTMLElement>('[data-bank-steps]').forEach((panel) => {
      panel.hidden = panel.dataset.bankSteps !== selected.id;
    });
    const amount = new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN', currencyDisplay: 'code' }).format(order.amount);
    root.querySelectorAll<HTMLElement>('[data-step-amount]').forEach((target) => {
      if (target.textContent !== amount) target.textContent = amount;
    });
    if (guided || !selected.url) {
      link.removeAttribute('href');
      return;
    }
    link.href = selected.url;
    text('[data-bank-open]', `Abrir ${selected.label}`);
    text('[data-bank-instructions]', `Abre ${selected.label} en tu celular para completar el pago.`);
    text('[data-bank-label]', selected.label);
    const image = el<HTMLImageElement>('[data-qr]');
    image.alt = `QR para pagar con ${selected.label} desde tu celular`;
    if (qrTarget !== selected.url) {
      image.src = paymentQR(selected.url);
      qrTarget = selected.url;
    }
  };
  el('[data-bank-picker]').addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.name !== 'payment_bank' || !active) return;
    selectedBankId = input.value;
    track('checkout_bank_selected', { bank: selectedBankId, mode: selectedPaymentOption(paymentOptions(active), selectedBankId)?.mode });
    try { sessionStorage.setItem(`${STORAGE}-bank`, selectedBankId); } catch { /* the current tab still keeps the selection */ }
    renderBanks(active);
  });
  el<HTMLAnchorElement>('[data-bank-open]').addEventListener('click', () => {
    if (selectedBankId) track('checkout_bank_opened', { bank: selectedBankId });
  });
  const support = el<HTMLAnchorElement>('[data-support]');
  const supportAddress = support.textContent ?? '';
  const renderTicket = (order: Order) => {
    const code = order.ticket_code ?? '';
    const email = order.attendee?.email ?? '';
    el('[data-ticket-card]').hidden = !code;
    text('[data-ticket-code]', code);
    text('[data-confirm-name]', order.attendee?.name ?? '');
    text('[data-confirm-email]', email);
    const qr = el<HTMLImageElement>('[data-ticket-qr]');
    if (code && qr.dataset.code !== code) {
      qr.src = paymentQR(code);
      qr.alt = `QR de tu entrada ${code}`;
      qr.dataset.code = code;
    }
    if (code) support.href = `mailto:${supportAddress}?subject=${encodeURIComponent(`Mi entrada ${code}`)}`;
    text('[data-email-status]', !code ? 'Estamos generando tu entrada…'
      : order.email === 'sent' ? `Te enviamos tu entrada por correo a ${email}. Si no la ves, revisa tu carpeta de spam.`
      : order.email === 'sending' ? `Estamos enviando tu entrada a ${email}…`
      : order.email === 'failed' ? `No pudimos enviar el correo a ${email}. Tu entrada es válida: guarda esta pantalla y escríbenos para reenviártela.`
      : 'Guarda esta pantalla o toma una captura: es tu entrada.');
  };
  const render = (order: Order) => {
    const wasPaid = active?.status === 'paid';
    const hadFocus = result.contains(document.activeElement);
    const bounds = result.getBoundingClientRect();
    const wasVisible = !result.hidden && bounds.top < window.innerHeight && bounds.bottom > 0;
    active = order;
    result.hidden = false;
    form.hidden = true;
    availability.hidden = true;
    const paid = order.status === 'paid';
    const voided = order.status === 'voided';
    // A paid order keeps checking only while its ticket email is on the way.
    awaitingPayment = paid ? order.email === 'sending' : !voided;
    root.classList.toggle('is-paid', paid);
    confirmation.hidden = !paid;
    el('[data-payment-pending]').hidden = paid;
    if (paid) {
      clearTimeout(timer);
      error.textContent = '';
      text('[data-code]', '');
      text('[data-copy-status]', '');
      el('[data-copy]').hidden = true;
      el<HTMLAnchorElement>('[data-bank-open]').removeAttribute('href');
      el<HTMLImageElement>('[data-qr]').removeAttribute('src');
      qrTarget = null;
      text('[data-confirm-ticket]', order.ticket);
      renderTicket(order);
      text('[data-confirm-amount]', new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN', currencyDisplay: 'code' }).format(order.amount));
      if (!wasPaid) {
        if (hadFocus) confirmation.focus({ preventScroll: true });
        if (wasVisible) confirmation.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
      return;
    }
    text('[data-payment-state]', voided ? 'El código fue anulado. Contacta con la organización.'
      : order.status === 'pending_confirmation' ? 'Pago recibido por el banco, pendiente de confirmación.'
      : order.status === 'creating' ? 'Estamos recuperando tu código de pago.' : 'Tu código está listo. El pago está pendiente.');
    text('[data-ticket]', order.ticket);
    text('[data-total-label]', 'Total a pagar');
    text('[data-amount]', new Intl.NumberFormat('es-PE', { style: 'currency', currency: 'PEN', currencyDisplay: 'code' }).format(order.amount));
    text('[data-code]', voided ? '' : order.payment_coupon_code ?? 'Pendiente');
    el('.checkout-codes').hidden = voided;
    renderBanks(order);
    el('[data-payment-guide]').hidden = voided || order.status === 'creating';
    el('[data-copy]').hidden = voided || !order.payment_coupon_code;
    text('[data-payment-help]', voided ? 'Este código ya no está disponible para pagar.'
      : `Tu entrada se confirmará aquí automáticamente cuando recibamos el pago.${order.code_email === 'sent'
        ? ' También te enviamos este código por correo.' : ''}`);
  };
  async function check() {
    if (busy || !token || document.hidden || !navigator.onLine || Date.now() - lastRefresh < 15000) { schedule(); return; }
    busy = true;
    lastRefresh = Date.now();
    try {
      const order = await api('GET');
      failures = 0;
      error.textContent = '';
      const previous = active;
      if (!previous && !lockedBuyer) track('checkout_resumed', { status: order.status });
      trackOrder(order, previous);
      render(order);
    } catch (e) {
      failures++;
      const code = (e as Error).message;
      if (code === 'not_found') awaitingPayment = false;
      if (!active) {
        showError(code);
        if (failures === 1) fail(code); // polling retries the same error: count it once
      }
    } finally { busy = false; schedule(); }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else if (awaitingPayment) void check();
  });
  window.addEventListener('online', () => { if (awaitingPayment) void check(); });
  window.addEventListener('offline', () => clearTimeout(timer));
  window.addEventListener('pagehide', () => clearTimeout(timer));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    error.textContent = '';
    const data = new FormData(form);
    const retry = Boolean(lockedBuyer);
    const buyer = lockedBuyer ?? {
      ticket_id: String(data.get('ticket_id') ?? ''), name: String(data.get('name') ?? ''),
      email: String(data.get('email') ?? ''), document: String(data.get('document') ?? ''), role: String(data.get('role') ?? ''),
      consent: data.get('consent') === 'on', website: String(data.get('website') ?? ''),
    };
    // A retry of an issued order needs no new check, but the server decides: always send a fresh token.
    if (siteKey && !lockedBuyer && !human) {
      verify();
      showError('verification_pending');
      fail('verification_pending');
      return;
    }
    if (!token) {
      token = crypto.randomUUID();
      try { sessionStorage.setItem(STORAGE, token); } catch { /* this tab still retains the token in memory */ }
    }
    track('checkout_submitted', { role: String(buyer.role), retry });
    busy = true;
    awaitingPayment = true;
    fields.disabled = true;
    create.textContent = 'Generando tu código…';
    try {
      const order = await api('POST', { ...buyer, turnstile: human || undefined });
      failures = 0;
      lockedBuyer = buyer;
      if (order.status !== 'paid') track('checkout_code_issued', { status: order.status, code_email: order.code_email, retry });
      trackOrder(order, active);
      render(order);
      (order.status === 'paid' ? confirmation : result).focus({ preventScroll: true });
    } catch (e) {
      const code = (e as Error).message;
      // Field validation runs before any order is saved. For network/provider errors the buyer
      // stays locked so retries cannot accidentally request a second or different charge.
      if (!['name', 'email', 'role', 'consent', 'ticket', 'bad_request', 'disabled', 'rate_limited', 'order_conflict', 'code_unavailable',
        'verification', 'verification_unavailable', 'email_limit', 'sold_out', 'seats_held'].includes(code)) lockedBuyer = buyer;
      else awaitingPayment = false;
      if (code === 'sold_out') {
        enabled = false;
        availability.textContent = messages.sold_out;
      }
      showError(code);
      fail(code);
    } finally {
      resetVerification();
      busy = false;
      fields.disabled = !enabled;
      if (lockedBuyer) {
        form.querySelectorAll<HTMLInputElement>('input').forEach((input) => { input.disabled = true; });
        create.textContent = 'Recuperar el mismo código';
      } else create.textContent = 'Comprar entrada';
      schedule();
    }
  });
  el<HTMLButtonElement>('[data-copy]').addEventListener('click', async () => {
    if (!active?.payment_coupon_code || ['paid', 'voided'].includes(active.status)) return;
    try {
      await navigator.clipboard.writeText(active.payment_coupon_code);
      text('[data-copy-status]', 'Código copiado.');
      track('checkout_code_copied', { result: 'copied' });
    } catch {
      text('[data-copy-status]', 'Selecciona el código y cópialo manualmente.');
      track('checkout_code_copied', { result: 'manual' });
    }
  });

  void (async () => {
    try {
      const response = await fetch('/api/payments/catalog', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error('disabled');
      siteKey = typeof data.turnstile_site_key === 'string' ? data.turnstile_site_key : '';
      enabled = data.enabled === true && data.sold_out !== true && data.seats_available !== false;
      availability.textContent = data.enabled !== true ? messages.disabled
        : data.sold_out === true ? messages.sold_out
        : data.seats_available === false ? messages.seats_held
        : 'Completa tus datos para generar el código de pago.';
      fields.disabled = !enabled;
      track('checkout_availability', { state: data.enabled !== true ? 'disabled' : data.sold_out === true ? 'sold_out' : data.seats_available === false ? 'seats_held' : 'open' });
      // Existing orders remain consultable even when issuing new codes has been switched off.
      if (token) await check();
    } catch {
      availability.textContent = messages.disabled;
      track('checkout_availability', { state: 'error' });
    }
  })();
}
