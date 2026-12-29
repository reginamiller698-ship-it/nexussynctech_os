export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type Table<Row, Insert = Partial<Row>, Update = Partial<Insert>> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

export type Profile = {
  id: string;
  full_name: string;
  role: 'admin' | 'client';
  phone: string | null;
  created_at: string;
};

export type Client = {
  id: string;
  auth_user_id: string;
  name: string;
  email: string;
  phone: string | null;
  wallet_auto_pay_enabled: boolean;
  created_at: string;
};

export type WalletAccount = {
  client_id: string;
  balance_minor: number;
  currency: 'GHS';
  updated_at: string;
};

export type WalletTopup = {
  id: string;
  client_id: string;
  reference: string;
  amount_minor: number;
  currency: 'GHS';
  status: 'pending' | 'paid' | 'failed';
  paid_months: number;
  paid_at: string | null;
  created_at: string;
};

export type WalletTransaction = {
  id: string;
  client_id: string;
  topup_id: string | null;
  invoice_id: string | null;
  entry_type: 'top_up' | 'invoice_payment' | 'prepaid_credit';
  reference: string;
  amount_minor: number;
  currency: 'GHS';
  description: string;
  created_at: string;
};

export type Website = {
  id: string;
  client_id: string;
  name: string;
  url: string;
  status: 'unknown' | 'online' | 'offline';
  checked_at: string | null;
  check_message: string | null;
  created_at: string;
};

export type Service = {
  id: string;
  client_id: string;
  website_id: string | null;
  name: string;
  amount_minor: number;
  currency: 'GHS';
  billing_interval: 'monthly' | 'yearly' | 'one-time';
  next_due_on: string;
  expires_on: string | null;
  service_type: 'standard' | 'backend_hosting';
  backend_status: 'unknown' | 'online' | 'degraded' | 'offline';
  api_status: 'unknown' | 'online' | 'degraded' | 'offline';
  paystack_api_status: 'unknown' | 'online' | 'degraded' | 'offline';
  sms_api_status: 'unknown' | 'online' | 'degraded' | 'offline';
  status_checked_at: string | null;
  active: boolean;
  created_at: string;
};

export type Invoice = {
  id: string;
  client_id: string;
  service_id: string;
  amount_minor: number;
  currency: 'GHS';
  due_on: string;
  status: 'open' | 'paid' | 'cancelled';
  created_at: string;
};

export type Payment = {
  id: string;
  client_id: string;
  invoice_id: string;
  reference: string;
  amount_minor: number;
  currency: 'GHS';
  status: 'pending' | 'paid' | 'failed';
  paid_months: number;
  paid_at: string | null;
  created_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: Table<Profile, Pick<Profile, 'id'> & Partial<Profile>>;
      clients: Table<Client, Omit<Client, 'id' | 'created_at' | 'wallet_auto_pay_enabled'> & Partial<Pick<Client, 'wallet_auto_pay_enabled'>>>;
      websites: Table<Website, Omit<Website, 'id' | 'created_at' | 'status' | 'checked_at' | 'check_message'> & Partial<Pick<Website, 'status' | 'checked_at' | 'check_message'>>>;
      services: Table<Service, Omit<Service, 'id' | 'created_at' | 'currency' | 'active' | 'expires_on' | 'service_type' | 'backend_status' | 'api_status' | 'paystack_api_status' | 'sms_api_status' | 'status_checked_at'> & Partial<Pick<Service, 'currency' | 'active' | 'expires_on' | 'service_type' | 'backend_status' | 'api_status' | 'paystack_api_status' | 'sms_api_status' | 'status_checked_at'>>>;
      invoices: Table<Invoice, Omit<Invoice, 'id' | 'created_at' | 'status' | 'currency'> & Partial<Pick<Invoice, 'status' | 'currency'>>>;
      payments: Table<Payment, Omit<Payment, 'id' | 'created_at' | 'paid_at' | 'paid_months'> & Partial<Pick<Payment, 'status' | 'paid_at' | 'paid_months'>>>;
      wallet_accounts: Table<WalletAccount, WalletAccount>;
      wallet_topups: Table<WalletTopup, Omit<WalletTopup, 'id' | 'created_at' | 'paid_at' | 'status'> & Partial<Pick<WalletTopup, 'status' | 'paid_at'>>>;
      wallet_transactions: Table<WalletTransaction, Omit<WalletTransaction, 'id' | 'created_at'>>;
    };
    Views: Record<string, never>;
    Functions: {
      create_invoice_for_service: {
        Args: { p_service_id: string; p_due_on?: string };
        Returns: Invoice[];
      };
      delete_service_as_admin: {
        Args: { p_service_id: string };
        Returns: undefined;
      };
      delete_invoice_as_admin: {
        Args: { p_invoice_id: string };
        Returns: undefined;
      };
      delete_payment_as_admin: {
        Args: { p_payment_id: string };
        Returns: undefined;
      };
      delete_client_as_admin: {
        Args: { p_client_id: string };
        Returns: undefined;
      };
      create_pending_payment: {
        Args: { p_user_id: string; p_invoice_id: string; p_reference: string; p_months?: number };
        Returns: string;
      };
      confirm_paystack_payment: {
        Args: { p_reference: string; p_amount_minor: number; p_currency: string };
        Returns: boolean;
      };
      mark_paystack_payment_failed: {
        Args: { p_reference: string };
        Returns: undefined;
      };
      cancel_paystack_payment: {
        Args: { p_reference: string };
        Returns: boolean;
      };
      create_wallet_topup: {
        Args: { p_user_id: string; p_reference: string; p_amount_minor: number };
        Returns: string;
      };
      confirm_wallet_topup: {
        Args: { p_reference: string; p_amount_minor: number; p_currency: string };
        Returns: boolean;
      };
      mark_wallet_topup_failed: {
        Args: { p_reference: string };
        Returns: undefined;
      };
      settle_invoice_from_wallet: {
        Args: { p_invoice_id: string; p_reference: string; p_months?: number; p_require_auto_pay?: boolean };
        Returns: string;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
