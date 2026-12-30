import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { apiPost } from './lib/api';
import type { Client, Invoice, Payment, Profile, Service, Website } from './lib/database.types';
import { isSupabaseConfigured, supabase } from './lib/supabase';
import brandMark from '../745697650785827058.jpg';

type Page = 'Overview' | 'Clients' | 'Websites' | 'Services' | 'Invoices' | 'Payments' | 'Profile' | 'Help';
type PageData = { title: Page; icon: string };
type CheckResult = { status: 'online' | 'offline' | 'cached'; checkedAt: string; message?: string; source?: 'manual' };
type PaymentInit = { authorizationUrl: string; reference: string };
type PaymentVerify = { status: 'paid' | 'pending' | 'failed' };
type InviteResult = { client: Client };

const adminPages: PageData[] = [
  { title: 'Overview', icon: '▦' },
  { title: 'Clients', icon: '♙' },
  { title: 'Websites', icon: '◎' },
  { title: 'Services', icon: '▤' },
  { title: 'Invoices', icon: '▧' },
  { title: 'Payments', icon: '◫' },
  { title: 'Profile', icon: '◉' },
  { title: 'Help', icon: '?' },
];
const clientPages = adminPages.filter(({ title }) => title !== 'Clients');

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

function formValue(form: HTMLFormElement, name: string): string {
  const value = new FormData(form).get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function amountInPesewas(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new Error('Enter an amount with no more than two decimal places.');
  }
  const amount = Number(value);
  const pesewas = Math.round(amount * 100);
  if (!Number.isSafeInteger(pesewas) || pesewas <= 0) throw new Error('Amount must be greater than zero.');
  return pesewas;
}

function money(amountMinor: number): string {
  return new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' }).format(amountMinor / 100);
}

function shortDate(value: string | null): string {
  if (!value) return 'Not checked yet';
  const date = value.length === 10 ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : date.toLocaleDateString('en-GH', { day: 'numeric', month: 'short', year: 'numeric' });
}

function relativeDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : date.toLocaleString('en-GH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function statusLabel(status: string, dueOn?: string): string {
  if (status === 'open' && dueOn && dueOn < new Date().toISOString().slice(0, 10)) return 'Overdue';
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function App() {
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [clients, setClients] = useState<Client[]>([]);
  const [websites, setWebsites] = useState<Website[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [page, setPage] = useState<Page>('Overview');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [serviceClientId, setServiceClientId] = useState('');
  const [confirmation, setConfirmation] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
  } | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const searchRef = useRef<HTMLInputElement>(null);
  const callbackHandled = useRef(false);
  const confirmationResolver = useRef<((confirmed: boolean) => void) | null>(null);

  function requestConfirmation(title: string, message: string, confirmLabel: string): Promise<boolean> {
    return new Promise((resolve) => {
      confirmationResolver.current = resolve;
      setConfirmation({ title, message, confirmLabel });
    });
  }

  function resolveConfirmation(confirmed: boolean): void {
    const resolve = confirmationResolver.current;
    confirmationResolver.current = null;
    setConfirmation(null);
    resolve?.(confirmed);
  }

  useEffect(() => {
    const finishBoot = () => setBooting(false);
    const timer = window.setTimeout(finishBoot, 2400);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Enter') finishBoot();
    };
    window.addEventListener('keydown', onKey);
    document.querySelector('.boot-screen')?.addEventListener('click', finishBoot);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const isAdmin = profile?.role === 'admin';
  const pages = isAdmin ? adminPages : clientPages;
  const workspacePages = pages.filter(({ title }) => title !== 'Profile' && title !== 'Help');
  const accountPages = pages.filter(({ title }) => title === 'Profile' || title === 'Help');
  const clientNames = useMemo(() => new Map(clients.map((client) => [client.id, client.name])), [clients]);
  const serviceNames = useMemo(() => new Map(services.map((service) => [service.id, service.name])), [services]);
  const invoiceNames = useMemo(
    () => new Map(invoices.map((invoice) => [invoice.id, serviceNames.get(invoice.service_id) ?? 'Service'])),
    [invoices, serviceNames],
  );
  const openInvoices = invoices.filter((invoice) => invoice.status === 'open');
  const outstanding = openInvoices.reduce((total, invoice) => total + invoice.amount_minor, 0);
  const pageMatches = pages.filter(({ title }) => title.toLowerCase().includes(search.trim().toLowerCase()));

  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (sessionError) setError(`Could not restore your session: ${sessionError.message}`);
      setSession(data.session);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) {
        setProfile(null);
        setClients([]);
        setWebsites([]);
        setServices([]);
        setInvoices([]);
        setPayments([]);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const loadData = useCallback(async () => {
    if (!supabase || !session) return;
    setLoading(true);
    setError('');
    try {
      const [profileResult, clientResult, websiteResult, serviceResult, invoiceResult, paymentResult] =
        await Promise.all([
          supabase.from('profiles').select('*').eq('id', session.user.id).single(),
          supabase.from('clients').select('*').order('created_at', { ascending: false }),
          supabase.from('websites').select('*').order('created_at', { ascending: false }),
          supabase.from('services').select('*').order('created_at', { ascending: false }),
          supabase.from('invoices').select('*').order('due_on', { ascending: true }),
          supabase.from('payments').select('*').order('created_at', { ascending: false }),
        ]);
      const firstError = [
        profileResult.error,
        clientResult.error,
        websiteResult.error,
        serviceResult.error,
        invoiceResult.error,
        paymentResult.error,
      ].find(Boolean);
      if (firstError) throw new Error(`Could not load portal data: ${firstError.message}`);
      if (!profileResult.data) throw new Error('Your portal profile is missing. Contact the administrator.');

      setProfile(profileResult.data);
      setClients(clientResult.data ?? []);
      setWebsites(websiteResult.data ?? []);
      setServices(serviceResult.data ?? []);
      setInvoices(invoiceResult.data ?? []);
      setPayments(paymentResult.data ?? []);
    } catch (loadError) {
      setError(messageOf(loadError));
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (session) void loadData();
  }, [loadData, session]);

  useEffect(() => {
    const client = supabase;
    if (!session || !client) return;
    const channel = client
      .channel(`portal-updates-${session.user.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'websites' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'services' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, () => void loadData())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, () => void loadData())
      .subscribe((status, subscribeError) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          setError(subscribeError?.message ?? 'Live updates are unavailable. Refresh to load the latest data.');
        }
      });
    return () => {
      void client.removeChannel(channel);
    };
  }, [loadData, session]);

  useEffect(() => {
    if (!session || callbackHandled.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('payment') !== 'callback') return;
    callbackHandled.current = true;
    const reference = params.get('reference');
    window.history.replaceState({}, '', `${window.location.pathname}#Payments`);
    setPage('Payments');
    if (!reference) {
      setError('Paystack returned without a payment reference. Check Payments or contact support.');
      return;
    }
    setSaving(true);
    void apiPost<PaymentVerify>('/api/payments/verify', { reference })
      .then(() => {
        setNotice('Payment confirmed by Paystack.');
        return loadData();
      })
      .catch((verifyError: unknown) => setError(messageOf(verifyError)))
      .finally(() => setSaving(false));
  }, [loadData, session]);

  useEffect(() => {
    const updateClock = () => setClock(new Date());
    const timer = window.setInterval(updateClock, 30_000);
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === 'Escape') {
        setSearch('');
        setNotificationsOpen(false);
        searchRef.current?.blur();
      }
    };
    window.addEventListener('keydown', onShortcut);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', onShortcut);
    };
  }, []);

  async function runAction(action: () => Promise<string | void>, successMessage: string): Promise<void> {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const actionMessage = await action();
      setNotice(actionMessage || successMessage);
      await loadData();
    } catch (actionError) {
      setError(messageOf(actionError));
    } finally {
      setSaving(false);
    }
  }

  async function signIn(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const email = formValue(form, 'email');
    const password = (new FormData(form).get('password') ?? '').toString();
    if (!email || !password) {
      setError('Enter your email address and password.');
      return;
    }
    if (!supabase) return;
    setSaving(true);
    setError('');
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
    if (signInError) setError(`Could not sign in: ${signInError.message}`);
    setSaving(false);
  }

  async function resetPassword(): Promise<void> {
    const email = document.querySelector<HTMLInputElement>('#login-email')?.value.trim() ?? '';
    if (!email || !supabase) {
      setError('Enter your email address first.');
      return;
    }
    setSaving(true);
    setError('');
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/`,
    });
    setSaving(false);
    if (resetError) setError(`Could not send a reset link: ${resetError.message}`);
    else setNotice('If the account exists, Supabase will email a password reset link.');
  }

  async function signOut(): Promise<void> {
    if (!supabase) return;
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(`Could not sign out: ${signOutError.message}`);
  }

  async function inviteClient(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const values = { name: formValue(form, 'name'), email: formValue(form, 'email'), phone: formValue(form, 'phone') };
    await runAction(async () => {
      await apiPost<InviteResult>('/api/admin/clients', values);
      form.reset();
    }, 'Client invited. Supabase has sent the account setup email.');
  }

  async function addWebsite(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const client = supabase;
    if (!client) return;
    const form = event.currentTarget;
    const values = {
      client_id: formValue(form, 'client_id'),
      name: formValue(form, 'name'),
      url: formValue(form, 'url'),
    };
    await runAction(async () => {
      const { error: insertError } = await client.from('websites').insert(values);
      if (insertError) throw new Error(`Could not add website: ${insertError.message}`);
      form.reset();
    }, 'Website added.');
  }

  async function addService(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const client = supabase;
    if (!client) return;
    const form = event.currentTarget;
    let price: number;
    try {
      price = amountInPesewas(formValue(form, 'amount'));
    } catch (amountError) {
      setError(messageOf(amountError));
      return;
    }
    const clientId = formValue(form, 'client_id');
    const websiteId = formValue(form, 'website_id');
    const values = {
      client_id: clientId,
      website_id: websiteId || null,
      name: formValue(form, 'name'),
      amount_minor: price,
      currency: 'GHS' as const,
      billing_interval: formValue(form, 'billing_interval') as Service['billing_interval'],
      next_due_on: formValue(form, 'next_due_on'),
      active: true,
    };
    await runAction(async () => {
      const { error: insertError } = await client.from('services').insert(values);
      if (insertError) throw new Error(`Could not add service: ${insertError.message}`);
      form.reset();
      setServiceClientId('');
    }, 'Service added.');
  }

  async function issueInvoice(service: Service): Promise<void> {
    const client = supabase;
    if (!client) return;
    await runAction(async () => {
      const { error: issueError } = await client.rpc('create_invoice_for_service', {
        p_service_id: service.id,
        p_due_on: service.next_due_on,
      });
      if (issueError) throw new Error(`Could not issue invoice: ${issueError.message}`);
    }, `Invoice issued for ${service.name}.`);
  }

  async function toggleService(service: Service): Promise<void> {
    const client = supabase;
    if (!client) return;
    await runAction(async () => {
      const { data, error: updateError } = await client
        .from('services')
        .update({ active: !service.active })
        .eq('id', service.id)
        .select('id')
        .maybeSingle();
      if (updateError) throw new Error(`Could not update service: ${updateError.message}`);
      if (!data) throw new Error('This service could not be updated.');
    }, `${service.name} ${service.active ? 'deactivated' : 'reactivated'}.`);
  }

    async function setServiceExpiry(service: Service): Promise<void> {
      const client = supabase;
      if (!client) return;
      const nextExpiry = window.prompt(
        `Set an expiry date for ${service.name}`,
        service.expires_on ?? service.next_due_on,
      );
      if (!nextExpiry) return;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextExpiry)) {
        setError('Enter a valid expiry date in YYYY-MM-DD format.');
        return;
      }
      if (nextExpiry < service.next_due_on) {
        setError('The expiration date must be on or after the next due date.');
        return;
      }
      await runAction(async () => {
        const { data, error: updateError } = await client
          .from('services')
          .update({ expires_on: nextExpiry })
          .eq('id', service.id)
          .select('id')
          .maybeSingle();
        if (updateError) throw new Error(`Could not update service expiry: ${updateError.message}`);
        if (!data) throw new Error('This service could not be updated.');
      }, `Expiry set to ${shortDate(nextExpiry)}.`);
    }

  async function cancelInvoice(invoice: Invoice): Promise<void> {
    const client = supabase;
    if (!client) return;
    await runAction(async () => {
      const { data, error: cancelError } = await client
        .from('invoices')
        .update({ status: 'cancelled' })
        .eq('id', invoice.id)
        .eq('status', 'open')
        .select('id')
        .maybeSingle();
      if (cancelError) throw new Error(`Could not cancel invoice: ${cancelError.message}`);
      if (!data) throw new Error('This invoice has already been paid or cancelled.');
    }, 'Invoice cancelled.');
  }

  async function removeClient(client: Client): Promise<void> {
    const supabaseClient = supabase;
    if (!supabaseClient || !(await requestConfirmation(
      'Remove client',
      `Remove ${client.name} and all linked records?`,
      'Remove client',
    ))) return;
    await runAction(async () => {
      const { error: deleteError } = await supabaseClient.rpc('delete_client_as_admin', { p_client_id: client.id });
      if (deleteError) {
        if (deleteError.message.includes('paid client history')) {
          throw new Error('Paid client invoices and payment history are preserved; this client cannot be deleted.');
        }
        if (deleteError.message.includes('unresolved payment attempts')) {
          throw new Error('This client has an unresolved payment attempt. Verify or wait for it before deleting.');
        }
        throw new Error(`Could not remove client: ${deleteError.message}`);
      }
    }, 'Client removed.');
  }

  async function removeInvoice(invoice: Invoice): Promise<void> {
    const supabaseClient = supabase;
    if (!supabaseClient) return;
    if (invoice.status === 'paid') {
      setError('Paid invoices are preserved and cannot be removed.');
      return;
    }
    if (!(await requestConfirmation(
      'Remove invoice',
      `Remove invoice ${invoice.id.slice(0, 8)}?`,
      'Remove invoice',
    ))) return;
    await runAction(async () => {
      const { error: deleteError } = await supabaseClient.rpc('delete_invoice_as_admin', { p_invoice_id: invoice.id });
      if (deleteError) {
        if (deleteError.message.includes('paid invoices')) throw new Error('Paid invoices are preserved and cannot be removed.');
        if (deleteError.message.includes('unresolved payment attempts')) throw new Error('This invoice has an unresolved payment attempt. Verify or wait for it before removing.');
        throw new Error(`Could not remove invoice: ${deleteError.message}`);
      }
    }, 'Invoice removed.');
  }

  async function removeService(service: Service): Promise<void> {
    const client = supabase;
    if (!client || !(await requestConfirmation(
      'Remove service',
      `Remove ${service.name}? Unpaid invoices and failed payment attempts will also be removed. Resolve pending attempts first.`,
      'Remove service',
    ))) return;
    await runAction(async () => {
      const { error: deleteError } = await client.rpc('delete_service_as_admin', { p_service_id: service.id });
      if (deleteError) {
        if (deleteError.message.includes('paid service history')) {
          throw new Error('Paid service history is preserved and cannot be deleted.');
        }
        if (deleteError.message.includes('unresolved payment attempts')) {
          throw new Error('This service has an unresolved payment attempt. Verify or wait for it before deleting.');
        }
        throw new Error(`Could not remove service: ${deleteError.message}`);
      }
    }, 'Service removed.');
  }

  async function removePayment(payment: Payment): Promise<void> {
    const supabaseClient = supabase;
    if (!supabaseClient) return;
    if (payment.status === 'paid') {
      setError('Paid payment records are preserved and cannot be removed.');
      return;
    }
    if (!(await requestConfirmation(
      'Remove payment',
      `Remove ${payment.status === 'pending' ? 'pending ' : ''}payment ${payment.reference}?`,
      'Remove payment',
    ))) return;
    await runAction(async () => {
      const { error: deleteError } = await supabaseClient.rpc('delete_payment_as_admin', { p_payment_id: payment.id });
      if (deleteError) {
        if (deleteError.message.includes('paid payment records')) throw new Error('Paid payment records are preserved and cannot be removed.');
        throw new Error(`Could not remove payment: ${deleteError.message}`);
      }
    }, 'Payment record removed.');
  }

  async function markPaymentWrong(payment: Payment): Promise<void> {
    const supabaseClient = supabase;
    if (!supabaseClient) return;
    if (payment.status !== 'pending') return;
    if (!(await requestConfirmation(
      'Mark wrong transaction',
      `Mark payment ${payment.reference} as a wrong transaction? The pending attempt will be failed so the invoice can be retried.`,
      'Mark wrong transaction',
    ))) return;
    await runAction(async () => {
      const { error } = await supabaseClient.rpc('mark_paystack_payment_failed', { p_reference: payment.reference });
      if (error) throw new Error(`Could not mark payment as wrong: ${error.message}`);
    }, 'Payment marked as a wrong transaction.');
  }

  async function cancelPendingPayment(payment: Payment): Promise<void> {
    const supabaseClient = supabase;
    if (!supabaseClient) return;
    if (payment.status !== 'pending') return;
    if (!(await requestConfirmation(
      'Cancel pending payment',
      `Cancel payment ${payment.reference}? This releases the pending attempt so the invoice can be retried.`,
      'Cancel attempt',
    ))) return;
    await runAction(async () => {
      const result = await apiPost<{ status: string }>('/api/payments/verify', { reference: payment.reference, action: 'cancel' });
      if (result.status !== 'failed') throw new Error('The pending payment attempt could not be cancelled.');
    }, 'Pending payment cancelled. You can retry now.');
  }

  async function checkWebsite(website: Website): Promise<void> {
    await runAction(async () => {
      const result = await apiPost<CheckResult>('/api/websites/check', { websiteId: website.id });
      if (result.source === 'manual') {
        return `Admin-set ${result.status} status kept.`;
      }
      if (result.status === 'cached') {
        setNotice(`Recently checked at ${relativeDate(result.checkedAt)}.`);
      }
    }, `${website.name} check complete.`);
  }

  async function verifyPayment(reference: string): Promise<void> {
    await runAction(async () => {
      const result = await apiPost<PaymentVerify>('/api/payments/verify', { reference });
      if (result.status === 'pending') return 'Paystack is still processing this payment.';
      if (result.status === 'failed') return 'Paystack marked this attempt as failed. The invoice remains open.';
      return 'Paystack confirmed this payment.';
    }, 'Paystack payment status checked.');
  }

  async function removeWebsite(website: Website): Promise<void> {
    const client = supabase;
    if (!client || !(await requestConfirmation(
      'Remove website',
      `Remove ${website.name} from the portal?`,
      'Remove website',
    ))) return;
    await runAction(async () => {
      const { error: deleteError } = await client.from('websites').delete().eq('id', website.id);
      if (deleteError) throw new Error(`Could not remove website: ${deleteError.message}`);
    }, 'Website removed.');
  }

  async function setWebsiteStatus(website: Website, status: 'online' | 'offline'): Promise<void> {
    const client = supabase;
    if (!client) return;
    await runAction(async () => {
      const { data, error: updateError } = await client
        .from('websites')
        .update({
          status,
          checked_at: new Date().toISOString(),
          check_message: `Manual status set to ${status} by administrator`,
        })
        .eq('id', website.id)
        .select('id')
        .maybeSingle();
      if (updateError) throw new Error(`Could not update website status: ${updateError.message}`);
      if (!data) throw new Error('This website could not be updated.');
    }, `${website.name} set ${status}.`);
  }

  async function startPayment(invoice: Invoice): Promise<void> {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await apiPost<PaymentInit>('/api/payments/initialize', { invoiceId: invoice.id });
      const checkout = new URL(result.authorizationUrl);
      if (checkout.protocol !== 'https:' || checkout.hostname !== 'checkout.paystack.com') {
        throw new Error('Paystack returned an unexpected checkout address. Contact support.');
      }
      window.location.assign(checkout.toString());
    } catch (paymentError) {
      setError(messageOf(paymentError));
      await loadData();
      setSaving(false);
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const client = supabase;
    if (!client || !profile) return;
    const form = event.currentTarget;
    const fullName = formValue(form, 'full_name');
    const phone = formValue(form, 'phone');
    const password = (new FormData(form).get('new_password') ?? '').toString();
    const passwordConfirm = (new FormData(form).get('confirm_password') ?? '').toString();
    if (password || passwordConfirm) {
      if (password.length < 8) {
        setError('New passwords must contain at least 8 characters.');
        return;
      }
      if (password !== passwordConfirm) {
        setError('The new password fields do not match.');
        return;
      }
    }
    await runAction(async () => {
      const { error: updateError } = await client
        .from('profiles')
        .update({ full_name: fullName, phone: phone || null })
        .eq('id', profile.id);
      if (updateError) throw new Error(`Could not save profile: ${updateError.message}`);
      if (password) {
        const { error: passwordError } = await client.auth.updateUser({ password });
        if (passwordError) throw new Error(`Profile saved, but password could not be changed: ${passwordError.message}`);
      }
    }, 'Profile saved.');
  }

  if (!session) {
    return (
      <>
        {booting && (
          <div className="boot-screen" role="dialog" aria-label="Starting NST OS">
            <button className="boot-skip" type="button" onClick={() => setBooting(false)}>Skip</button>
            <div className="boot-mark"><img src={brandMark} alt="" /></div>
            <div className="boot-word"><b>NST</b> <i>OS</i></div>
            <div className="boot-status"><span /><small>INITIALIZING WORKSPACE</small></div>
            <div className="boot-bars" aria-hidden="true">
              {Array.from({ length: 10 }, (_, index) => <i key={index} />)}
            </div>
          </div>
        )}
        <div className="login-page">
          <div className="login-brand">
            <img src={brandMark} alt="" />
            <span>NST <i>OS</i></span>
            <small>Client Service Portal</small>
          </div>
        <form className="login-card" onSubmit={signIn}>
          <div>
            <p className="eyebrow">SECURE CLIENT ACCESS</p>
            <h1>Welcome back</h1>
            <p className="muted">Sign in to manage your services and renewals.</p>
          </div>
          <label htmlFor="login-email">Email address</label>
          <input id="login-email" name="email" type="email" autoComplete="username" required />
          <label htmlFor="login-password">Password</label>
          <input id="login-password" name="password" type="password" autoComplete="current-password" required />
          {error && <div className="alert error" role="alert">{error}</div>}
          {notice && <div className="alert success" role="status">{notice}</div>}
          {!isSupabaseConfigured && (
            <div className="alert warning" role="status">
              Connect a Supabase project to enable real sign-in and portal data. See the setup steps in README.md.
            </div>
          )}
          <button className="button primary wide" type="submit" disabled={saving || !isSupabaseConfigured}>
            {saving ? 'Signing in…' : 'Sign in'}
            <span aria-hidden="true">→</span>
          </button>
          <button className="text-button" type="button" onClick={() => void resetPassword()} disabled={saving || !isSupabaseConfigured}>
            Forgot password?
          </button>
        </form>
          <p className="login-foot">Access is invitation-only. Contact Nexus Sync Tech if you need an account.</p>
        </div>
      </>
    );
  }

  if (loading && !profile) {
    return <div className="loading-screen"><span className="spinner" />Loading your secure workspace…</div>;
  }

  if (!profile) {
    return (
      <div className="login-page">
        <div className="login-card">
          <h1>Workspace unavailable</h1>
          <p className="muted">{error || 'Your profile is not available yet.'}</p>
          <button className="button" onClick={() => void signOut()}>Sign out</button>
        </div>
      </div>
    );
  }

  const greeting = profile.full_name.trim().split(/\s+/)[0] || (isAdmin ? 'Administrator' : 'there');

  return (
    <div className={`portal-shell${collapsed ? ' is-collapsed' : ''}`}>
      <aside className="sidebar">
        <a className="brand" href="#overview" onClick={(event) => { event.preventDefault(); setPage('Overview'); }}>
          <img src={brandMark} alt="" />
          <span className="brand-text"><b>NST <i>OS</i></b><small>Client Service Portal</small></span>
        </a>
        <div className="workspace">
          <span className="workspace-mark">NS</span>
          <span className="brand-text"><b>Nexus Sync Tech</b><small>Company workspace</small></span>
        </div>
        <button
          className="collapse-button"
          type="button"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={() => setCollapsed((current) => !current)}
        >
          <span aria-hidden="true">{collapsed ? '›' : '‹'}</span>
          <span className="brand-text">{collapsed ? 'Expand' : 'Collapse'}</span>
        </button>
        <nav className="navigation" aria-label="Main navigation">
          <p className="nav-label">WORKSPACE</p>
          {workspacePages.map(({ title, icon }) => (
            <button
              className={`nav-item${page === title ? ' active' : ''}`}
              key={title}
              type="button"
              title={title}
              aria-current={page === title ? 'page' : undefined}
              onClick={() => { setPage(title); setSearch(''); }}
            >
              <span className="nav-icon" aria-hidden="true">{icon}</span>
              <span className="brand-text">{title}</span>
              {title === 'Invoices' && openInvoices.length > 0 && <span className="nav-count">{openInvoices.length}</span>}
            </button>
          ))}
          <p className="nav-label account-label">ACCOUNT</p>
          {accountPages.map(({ title, icon }) => (
            <button
              className={`nav-item${page === title ? ' active' : ''}`}
              key={title}
              type="button"
              title={title}
              aria-current={page === title ? 'page' : undefined}
              onClick={() => { setPage(title); setSearch(''); }}
            >
              <span className="nav-icon" aria-hidden="true">{icon}</span>
              <span className="brand-text">{title}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-user">
          <span className="avatar">{(profile.full_name || session.user.email || 'U').slice(0, 1).toUpperCase()}</span>
          <span className="brand-text user-meta">
            <b>{profile.full_name || (isAdmin ? 'Administrator' : 'Client account')}</b>
            <small>{session.user.email}</small>
          </span>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumb"><span>NST OS</span><b>/</b><strong>{page}</strong></div>
          <div className="search-wrap">
            <span aria-hidden="true">⌕</span>
            <input
              ref={searchRef}
              type="search"
              aria-label="Search pages"
              placeholder="Search pages…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <kbd>Ctrl K</kbd>
            {search && (
              <div className="search-results" role="listbox">
                {pageMatches.length ? pageMatches.map(({ title }) => (
                  <button key={title} type="button" onClick={() => { setPage(title); setSearch(''); }}>
                    {title}<span>Open page</span>
                  </button>
                )) : <p>No matching pages.</p>}
              </div>
            )}
          </div>
          <div className="topbar-time"><span aria-hidden="true">◷</span>{clock.toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit' })}<small>{clock.toLocaleDateString('en-GH', { weekday: 'short', day: 'numeric', month: 'short' })}</small></div>
          <button className="icon-button" type="button" aria-label="Refresh portal data" title="Refresh portal data" disabled={loading} onClick={() => void loadData()}><span aria-hidden="true">↻</span></button>
          <div className="notification-wrap">
            <button className="icon-button" type="button" aria-label={`${openInvoices.length} open invoices`} aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}>
              <span aria-hidden="true">♧</span>
              {openInvoices.length > 0 && <b className="notification-count">{openInvoices.length}</b>}
            </button>
            {notificationsOpen && (
              <div className="notification-popover">
                <h3>Open invoices</h3>
                {openInvoices.length ? openInvoices.slice(0, 5).map((invoice) => (
                  <button key={invoice.id} type="button" onClick={() => { setPage('Invoices'); setNotificationsOpen(false); }}>
                    <b>{serviceNames.get(invoice.service_id) ?? 'Service invoice'}</b>
                    <small>{money(invoice.amount_minor)} · Due {shortDate(invoice.due_on)}</small>
                  </button>
                )) : <p>You’re all caught up.</p>}
              </div>
            )}
          </div>
          <span className="topbar-divider" />
          <button className="button signout" type="button" onClick={() => void signOut()}>Sign out</button>
        </header>

        <div className="content">
          {error && <div className="alert error page-alert" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
          {notice && <div className="alert success page-alert" role="status">{notice}<button type="button" aria-label="Dismiss message" onClick={() => setNotice('')}>×</button></div>}
          {loading && <div className="refresh-indicator"><span className="spinner small" />Syncing real portal data…</div>}

          {page === 'Overview' && (
            <>
              <section className="hero">
                <div><p className="eyebrow">{clock.toLocaleDateString('en-GH', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()}</p><h1>Welcome back, {greeting}</h1><p className="muted">{isAdmin ? 'Your clients, renewals and website health at a glance.' : 'Your websites, services and upcoming renewals.'}</p></div>
                <button className="button primary" type="button" onClick={() => setPage('Invoices')}>View invoices <span aria-hidden="true">→</span></button>
              </section>
              <div className="overview-grid">
                <div className="column">
                  <section className="panel">
                    <div className="section-heading"><div><p className="eyebrow">WORKSPACE</p><h2>At a glance</h2></div></div>
                    <div className="stats-grid">
                      {isAdmin && <Stat label="Clients" value={clients.length.toString()} icon="♙" />}
                      <Stat label="Websites" value={websites.length.toString()} icon="◎" />
                      <Stat label="Active services" value={services.filter((item) => item.active).length.toString()} icon="▤" />
                      <Stat label="Open invoices" value={openInvoices.length.toString()} icon="▧" />
                      <Stat label="Outstanding" value={money(outstanding)} icon="◫" />
                    </div>
                  </section>
                  <section className="panel">
                    <div className="section-heading"><div><p className="eyebrow">RENEWALS</p><h2>Hosting and domain services</h2></div><button className="text-button" type="button" onClick={() => setPage('Services')}>View all</button></div>
                    <ServiceRows services={services.slice(0, 4)} clients={clientNames} onIssue={issueInvoice} onToggle={toggleService} onSetExpiry={setServiceExpiry} onRemove={removeService} isAdmin={isAdmin} saving={saving} />
                  </section>
                </div>
                <div className="column">
                  <section className="panel">
                    <div className="section-heading"><div><p className="eyebrow">LIVE CHECKS</p><h2>Website status</h2></div><button className="text-button" type="button" onClick={() => setPage('Websites')}>Manage</button></div>
                    <WebsiteRows websites={websites.slice(0, 4)} clients={clientNames} onCheck={checkWebsite} onSetStatus={setWebsiteStatus} onRemove={removeWebsite} isAdmin={isAdmin} saving={saving} compact />
                  </section>
                  <section className="panel">
                    <div className="section-heading"><div><p className="eyebrow">QUICK ACCESS</p><h2>Jump to a section</h2></div></div>
                    <div className="quick-links">
                      {['Websites', 'Services', 'Invoices', 'Payments', ...(isAdmin ? ['Clients'] : [])].map((title) => (
                        <button key={title} className="quick-link" type="button" onClick={() => setPage(title as Page)}>
                          <span>{pages.find((item) => item.title === title)?.icon}</span>{title}<b aria-hidden="true">→</b>
                        </button>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            </>
          )}

          {page === 'Clients' && isAdmin && (
            <PageSection eyebrow="WORKSPACE" title="Clients" description="Invite clients and manage their service accounts.">
              <form className="form-grid form-card" onSubmit={(event) => void inviteClient(event)}>
                <h3>Invite a client</h3>
                <label>Business name<input name="name" minLength={2} maxLength={120} required placeholder="Business name" /></label>
                <label>Login email<input name="email" type="email" maxLength={254} required placeholder="name@business.com" /></label>
                <label>Phone (optional)<input name="phone" type="tel" maxLength={32} placeholder="+233…" /></label>
                <button className="button primary" type="submit" disabled={saving || clients.length >= 500}>Send invitation</button>
              </form>
              <div className="record-list">
                {clients.length ? clients.map((client) => (
                  <article className="record-row" key={client.id}>
                    <span className="record-icon">♙</span><div className="record-main"><b>{client.name}</b><small>{client.email}{client.phone ? ` · ${client.phone}` : ''}</small></div><StatusPill status="Active" /><button className="button subtle remove-button" type="button" disabled={saving} onClick={() => void removeClient(client)}>Remove</button>
                  </article>
                )) : <EmptyState title="No clients yet" detail="Invite a client above to start managing real services." />}
              </div>
            </PageSection>
          )}

          {page === 'Websites' && (
            <PageSection eyebrow="MONITORING" title="Websites" description="HTTPS availability checks run on request and are timestamped in Supabase.">
              {isAdmin && (
                <form className="form-grid form-card" onSubmit={(event) => void addWebsite(event)}>
                  <h3>Add a website</h3>
                  <label>Client<select name="client_id" required defaultValue=""><option value="" disabled>Select a client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
                  <label>Website name<input name="name" minLength={2} maxLength={120} required placeholder="Main website" /></label>
                  <label>HTTPS address<input name="url" type="url" pattern="https://.+" required placeholder="https://example.com" /></label>
                  <button className="button primary" type="submit" disabled={saving || clients.length === 0}>Add website</button>
                </form>
              )}
              <div className="record-list">
                {websites.length ? <WebsiteRows websites={websites} clients={clientNames} onCheck={checkWebsite} onSetStatus={setWebsiteStatus} onRemove={removeWebsite} isAdmin={isAdmin} saving={saving} /> : <EmptyState title="No websites recorded" detail={isAdmin ? 'Add a client website above to begin monitoring.' : 'Your administrator has not added a website yet.'} />}
              </div>
            </PageSection>
          )}

          {page === 'Services' && (
            <PageSection eyebrow="BILLING" title="Services" description="Hosting and domain services with real pricing and renewal dates.">
              {isAdmin && (
                <form className="form-grid form-card" onSubmit={(event) => void addService(event)}>
                  <h3>Add a service</h3>
                  <label>Client<select name="client_id" required value={serviceClientId} onChange={(event) => setServiceClientId(event.target.value)}><option value="" disabled>Select a client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
                  <label>Website (optional)<select name="website_id" defaultValue=""><option value="">Not linked to a website</option>{websites.filter((website) => website.client_id === serviceClientId).map((website) => <option key={website.id} value={website.id}>{website.name}</option>)}</select></label>
                  <label>Service name<input name="name" minLength={2} maxLength={120} required placeholder="Backend hosting" /></label>
                  <label>Price per period (GHS)<input name="amount" type="number" min="0.01" step="0.01" required placeholder="90.00" /></label>
                  <label>Billing interval<select name="billing_interval" required defaultValue="monthly"><option value="monthly">Monthly</option><option value="yearly">Yearly</option><option value="one-time">One-time</option></select></label>
                  <label>Renewal date<input name="next_due_on" type="date" required /></label>
                  <button className="button primary" type="submit" disabled={saving || clients.length === 0}>Add service</button>
                </form>
              )}
              <div className="record-list">
                {services.length ? <ServiceRows services={services} clients={clientNames} onIssue={issueInvoice} onToggle={toggleService} onSetExpiry={setServiceExpiry} onRemove={removeService} isAdmin={isAdmin} saving={saving} /> : <EmptyState title="No services recorded" detail={isAdmin ? 'Add a hosting or domain service above.' : 'Your administrator has not added a service yet.'} />}
              </div>
            </PageSection>
          )}

          {page === 'Invoices' && (
            <PageSection eyebrow="BILLING" title="Invoices" description="Invoice amounts are fixed when issued; payments are reconciled through Paystack.">
              <div className="record-list">
                {invoices.length ? invoices.map((invoice) => (
                  <article className="record-row" key={invoice.id}>
                    <span className="record-icon">▧</span>
                    <div className="record-main"><b>{serviceNames.get(invoice.service_id) ?? 'Service invoice'}</b><small>{clientNames.get(invoice.client_id) ?? 'Client'} · Due {shortDate(invoice.due_on)} · {money(invoice.amount_minor)}</small></div>
                    <StatusPill status={statusLabel(invoice.status, invoice.due_on)} />
                    {isAdmin && <button className="button subtle remove-button" type="button" disabled={saving} onClick={() => void removeInvoice(invoice)}>Remove</button>}
                    {invoice.status === 'open' && (isAdmin
                      ? <button className="button subtle" type="button" disabled={saving} onClick={() => void cancelInvoice(invoice)}>Cancel</button>
                      : <button className="button primary" type="button" disabled={saving} onClick={() => void startPayment(invoice)}>Pay now</button>)}
                  </article>
                )) : <EmptyState title="No invoices yet" detail={isAdmin ? 'Issue an invoice from a service to make it available for payment.' : 'No invoices are currently due.'} />}
              </div>
            </PageSection>
          )}

          {page === 'Payments' && (
            <PageSection eyebrow="TRANSACTIONS" title="Payments" description="Payment status comes from Paystack verification and signed webhooks.">
              <div className="record-list">
                {payments.length ? payments.map((payment) => (
                  <article className="record-row" key={payment.id}>
                    <span className="record-icon">◫</span><div className="record-main"><b>{invoiceNames.get(payment.invoice_id) ?? 'Service payment'}</b><small>{money(payment.amount_minor)} · {payment.currency} · {payment.paid_at ? `Paid ${relativeDate(payment.paid_at)}` : `Started ${relativeDate(payment.created_at)}`}</small><small className="reference">Ref: {payment.reference}</small></div><StatusPill status={payment.status} />{payment.status === 'pending' && <button className="button subtle" type="button" disabled={saving} onClick={() => void verifyPayment(payment.reference)}>Check status</button>}{payment.status === 'pending' && <button className="button subtle remove-button" type="button" disabled={saving} onClick={() => void cancelPendingPayment(payment)}>Cancel attempt</button>}{isAdmin && payment.status === 'pending' && <button className="button subtle remove-button" type="button" disabled={saving} onClick={() => void markPaymentWrong(payment)}>Mark wrong transaction</button>}{isAdmin && (payment.status === 'pending' || payment.status === 'failed') && <button className="button subtle remove-button" type="button" disabled={saving} onClick={() => void removePayment(payment)}>Remove</button>}
                  </article>
                )) : <EmptyState title="No payments recorded" detail="Verified payments will appear here automatically." />}
              </div>
            </PageSection>
          )}

          {page === 'Profile' && (
            <PageSection eyebrow="ACCOUNT" title="Profile" description="Update your account contact details.">
              <form className="form-grid profile-form" onSubmit={(event) => void saveProfile(event)}>
                <label>Full name<input name="full_name" defaultValue={profile.full_name} maxLength={120} required /></label>
                <label>Email address<input value={session.user.email ?? ''} readOnly /></label>
                <label>Phone<input name="phone" type="tel" defaultValue={profile.phone ?? ''} maxLength={32} placeholder="+233…" /></label>
                <label>New password (optional)<input name="new_password" type="password" autoComplete="new-password" minLength={8} placeholder="At least 8 characters" /></label>
                <label>Confirm new password<input name="confirm_password" type="password" autoComplete="new-password" minLength={8} placeholder="Re-enter new password" /></label>
                <button className="button primary" type="submit" disabled={saving}>Save changes</button>
              </form>
            </PageSection>
          )}

          {page === 'Help' && (
            <PageSection eyebrow="SUPPORT" title="Help & support" description="Need a hand with your client portal?">
              <div className="help-grid">
                <HelpCard title="How do I pay an invoice?" detail="Open Invoices, select Pay now, then complete checkout on Paystack’s secure payment page." />
                <HelpCard title="Where are my receipts?" detail="Verified payments appear on the Payments page after Paystack confirms them." />
                <HelpCard title="A website looks offline" detail="Open Websites and run a fresh HTTPS check. A check only measures availability from the portal server." />
                <HelpCard title="Need account support?" detail="Contact Nexus Sync Tech using your registered account email." />
              </div>
            </PageSection>
          )}
        </div>
      </main>
      {confirmation && (
        <div
          className="confirmation-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) resolveConfirmation(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') resolveConfirmation(false);
          }}
        >
          <section
            className="confirmation-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirmation-title"
            aria-describedby="confirmation-message"
          >
            <span className="confirmation-mark" aria-hidden="true">!</span>
            <p className="eyebrow">CONFIRM ACTION</p>
            <h2 id="confirmation-title">{confirmation.title}</h2>
            <p id="confirmation-message">{confirmation.message}</p>
            <div className="confirmation-actions">
              <button className="button subtle" type="button" autoFocus onClick={() => resolveConfirmation(false)}>Cancel</button>
              <button className="button danger" type="button" onClick={() => resolveConfirmation(true)}>{confirmation.confirmLabel}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, icon }: { label: string; value: string; icon: string }) {
  return <div className="stat-card"><span className="record-icon">{icon}</span><small>{label}</small><b>{value}</b></div>;
}

function PageSection({ eyebrow, title, description, children }: { eyebrow: string; title: string; description: string; children: ReactNode }) {
  return <section className="panel page-section"><div className="page-title"><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="muted">{description}</p></div>{children}</section>;
}

function StatusPill({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  const tone = normalized === 'online' || normalized === 'paid' || normalized === 'active' ? 'good' : normalized === 'offline' || normalized === 'overdue' || normalized === 'expired' || normalized === 'failed' ? 'bad' : normalized === 'open' || normalized === 'pending' ? 'warn' : '';
  return <span className={`status-pill ${tone}`}><i />{status}</span>;
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><span aria-hidden="true">◇</span><b>{title}</b><p>{detail}</p></div>;
}

function WebsiteRows({ websites, clients, onCheck, onSetStatus, onRemove, isAdmin, saving, compact = false }: {
  websites: Website[];
  clients: Map<string, string>;
  onCheck: (website: Website) => Promise<void>;
  onSetStatus: (website: Website, status: 'online' | 'offline') => Promise<void>;
  onRemove: (website: Website) => Promise<void>;
  isAdmin: boolean;
  saving: boolean;
  compact?: boolean;
}) {
  return (
    <div className="record-list">
      {websites.length ? websites.map((website) => (
        <article className="record-row" key={website.id}>
          <span className="record-icon">◎</span>
          <div className="record-main"><b>{website.name}</b><a href={website.url} target="_blank" rel="noreferrer">{website.url}</a>{!compact && <small>{clients.get(website.client_id) ?? 'Client'} · {website.check_message ?? 'Not checked'} · {shortDate(website.checked_at)}</small>}</div>
          <StatusPill status={website.status} />
          <button className="button subtle" type="button" disabled={saving} onClick={() => void onCheck(website)}>Check</button>
          {isAdmin && !compact && <button className="button subtle" type="button" disabled={saving} onClick={() => void onSetStatus(website, 'online')}>Set online</button>}
          {isAdmin && !compact && <button className="button subtle" type="button" disabled={saving} onClick={() => void onSetStatus(website, 'offline')}>Set offline</button>}
          {isAdmin && !compact && <button className="icon-button remove-button" type="button" aria-label={`Remove ${website.name}`} disabled={saving} onClick={() => void onRemove(website)}>×</button>}
        </article>
      )) : <EmptyState title="No websites recorded" detail="Website records will appear here when added." />}
    </div>
  );
}

function ServiceRows({ services, clients, onIssue, onToggle, onSetExpiry, onRemove, isAdmin, saving }: {
  services: Service[];
  clients: Map<string, string>;
  onIssue: (service: Service) => Promise<void>;
  onToggle: (service: Service) => Promise<void>;
  onSetExpiry: (service: Service) => Promise<void>;
  onRemove: (service: Service) => Promise<void>;
  isAdmin: boolean;
  saving: boolean;
}) {
  return (
    <div className="record-list">
      {services.length ? services.map((service) => (
        <article className="record-row" key={service.id}>
          <span className="record-icon">▤</span><div className="record-main"><b>{service.name}</b><small>{clients.get(service.client_id) ?? 'Client'} · {money(service.amount_minor)} / {service.billing_interval} · Renewal date: {shortDate(service.next_due_on)}{service.expires_on ? ` · Expiry: ${shortDate(service.expires_on)}` : ''}</small></div>
          <StatusPill status={!service.active ? 'Inactive' : service.expires_on && service.expires_on <= new Date().toISOString().slice(0, 10) ? 'Expired' : 'Active'} />
          {isAdmin && service.active && !(service.expires_on && service.expires_on <= new Date().toISOString().slice(0, 10)) && <button className="button subtle" type="button" disabled={saving} onClick={() => void onIssue(service)}>Issue invoice</button>}
          {isAdmin && <button className="button subtle" type="button" disabled={saving} onClick={() => void onSetExpiry(service)}>Set expiry</button>}
          {isAdmin && <button className="button subtle" type="button" disabled={saving} onClick={() => void onToggle(service)}>{service.active ? 'Deactivate' : 'Reactivate'}</button>}
          {isAdmin && <button className="icon-button remove-button" type="button" aria-label={`Remove ${service.name}`} disabled={saving} onClick={() => void onRemove(service)}>×</button>}
        </article>
      )) : <EmptyState title="No services recorded" detail="Service records will appear here when added." />}
    </div>
  );
}

function HelpCard({ title, detail }: { title: string; detail: string }) {
  return <article className="help-card"><span className="record-icon">?</span><div><b>{title}</b><p>{detail}</p></div></article>;
}

export default App;
