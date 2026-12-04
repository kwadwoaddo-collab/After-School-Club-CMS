// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ArchiveCentreDialog, isConfirmationMatch, type ArchiveImpact } from '../ArchiveCentreDialog';
import { ArchivedCentresList } from '../ArchivedCentresList';
import { CentreDangerZone } from '../CentreDangerZone';
import { InvoiceTable } from '@/features/finance/components/FinanceDashboardClient';

const pushMock = vi.fn();
const refreshMock = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, refresh: refreshMock, replace: vi.fn() }),
}));

const toastMock = vi.fn();
vi.mock('@/components/ui/ToastProvider', () => ({
    useToast: () => ({ toasts: [], toast: toastMock }),
}));

vi.mock('@/features/finance/actions', () => ({
    deleteInvoice: vi.fn(),
    voidInvoice: vi.fn(),
}));

const IMPACT: ArchiveImpact = {
    centreName: 'Dagenham',
    isLastActiveCentre: false,
    counts: { children: 12, bookings: 80, upcomingBookings: 0, registrations: 14, invoices: 30, unpaidInvoices: 0, staffMemberships: 3 },
};

function mockFetch(handlers: { impact?: ArchiveImpact; impactOk?: boolean; post?: { ok: boolean; status?: number; body?: unknown } }) {
    const fn = vi.fn(async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/archive-impact')) {
            return { ok: handlers.impactOk ?? true, json: async () => handlers.impact ?? IMPACT } as Response;
        }
        const post = handlers.post ?? { ok: true, body: { ok: true } };
        return { ok: post.ok, status: post.status ?? 200, json: async () => post.body ?? {}, _init: init } as unknown as Response;
    });
    vi.stubGlobal('fetch', fn);
    return fn;
}

function renderDialog(overrides: Partial<React.ComponentProps<typeof ArchiveCentreDialog>> = {}) {
    const props = { centreId: 'c1', centreName: 'Dagenham', isOpen: true, onClose: vi.fn(), onArchived: vi.fn(), ...overrides };
    render(<ArchiveCentreDialog {...props} />);
    return props;
}

beforeEach(() => {
    pushMock.mockClear();
    refreshMock.mockClear();
    toastMock.mockClear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('isConfirmationMatch', () => {
    it('is case-sensitive and ignores surrounding whitespace', () => {
        expect(isConfirmationMatch('  Dagenham ', 'Dagenham')).toBe(true);
        expect(isConfirmationMatch('dagenham', 'Dagenham')).toBe(false);
        expect(isConfirmationMatch('', 'Dagenham')).toBe(false);
    });
});

describe('ArchiveCentreDialog', () => {
    it('is an accessible modal dialog with a label and description, and moves focus inside', async () => {
        mockFetch({});
        renderDialog();
        const dialog = screen.getByRole('dialog');
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
        expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
        await screen.findByText('Children');
        expect(dialog.contains(document.activeElement)).toBe(true);
    });

    it('shows impact counts only (no personal data) and keeps confirm disabled until the exact name is typed', async () => {
        mockFetch({});
        renderDialog();
        await screen.findByText('Children');
        expect(screen.getByText('12')).toBeTruthy();
        const confirm = screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);

        const input = screen.getByLabelText(/to confirm/i);
        fireEvent.change(input, { target: { value: 'dagenham' } });
        expect(confirm.disabled).toBe(true);
        fireEvent.change(input, { target: { value: 'Dagenham' } });
        expect(confirm.disabled).toBe(false);
    });

    it('warns (without blocking) about unpaid invoices and upcoming bookings', async () => {
        mockFetch({ impact: { ...IMPACT, counts: { ...IMPACT.counts, unpaidInvoices: 2, futureBookings: 1 } } });
        renderDialog();
        const alert = await screen.findByText(/Outstanding items/);
        expect(alert.parentElement?.textContent).toMatch(/2 unpaid invoices and 1 upcoming booking\b/);
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        const confirm = screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement;
        // Typed name alone is not enough: the open-items tick-box is required too.
        expect(confirm.disabled).toBe(true);
        fireEvent.click(screen.getByLabelText(/I understand this centre has unpaid invoices/));
        expect(confirm.disabled).toBe(false);
    });

    it('sends acknowledgeOpenItems: true only after the tick-box when the centre has open items', async () => {
        const fetchMock = mockFetch({ impact: { ...IMPACT, counts: { ...IMPACT.counts, unpaidInvoices: 1 } } });
        const props = renderDialog();
        await screen.findByText(/Outstanding items/);
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByLabelText(/I understand this centre has unpaid invoices/));
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await waitFor(() => expect(props.onArchived).toHaveBeenCalledTimes(1));
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/archive'))!;
        expect(JSON.parse((call[1] as RequestInit).body as string)).toMatchObject({ confirmName: 'Dagenham', acknowledgeOpenItems: true });
    });

    it('does not send acknowledgeOpenItems when there are no open items', async () => {
        const fetchMock = mockFetch({});
        renderDialog();
        await screen.findByText('Children');
        expect(screen.queryByLabelText(/I understand this centre has unpaid invoices/)).toBeNull();
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/archive'))).toBe(true));
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/archive'))!;
        expect(JSON.parse((call[1] as RequestInit).body as string)).not.toHaveProperty('acknowledgeOpenItems');
    });

    it('on a 409 OPEN_ITEMS_ACK_REQUIRED shows the tick-box, then resends with acknowledgeOpenItems', async () => {
        let archiveCalls = 0;
        const bodies: unknown[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            if (String(url).endsWith('/archive-impact')) return { ok: true, json: async () => IMPACT } as Response;
            archiveCalls++;
            bodies.push(JSON.parse(init!.body as string));
            if (archiveCalls === 1) {
                return { ok: false, status: 409, json: async () => ({ code: 'OPEN_ITEMS_ACK_REQUIRED', error: 'open items', counts: {} }) } as unknown as Response;
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
        }));
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        const alert = await screen.findByText(/Tick the box below/);
        expect(alert.getAttribute('role')).toBe('alert');
        expect(props.onArchived).not.toHaveBeenCalled();
        const confirm = screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);
        fireEvent.click(screen.getByLabelText(/I understand this centre has unpaid invoices/));
        fireEvent.click(confirm);
        await waitFor(() => expect(props.onArchived).toHaveBeenCalledTimes(1));
        expect(bodies[0]).not.toHaveProperty('acknowledgeOpenItems');
        expect(bodies[1]).toMatchObject({ acknowledgeOpenItems: true });
    });

    it('treats a 409 LAST_ACTIVE_CENTRE differently: shows its message and no tick-box', async () => {
        mockFetch({ post: { ok: false, status: 409, body: { code: 'LAST_ACTIVE_CENTRE', error: 'You cannot archive your last active centre.' } } });
        renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await screen.findByText('You cannot archive your last active centre.');
        expect(screen.queryByLabelText(/I understand this centre has unpaid invoices/)).toBeNull();
    });

    it('accepts upcomingBookings as an alias and works without centreName/isLastActiveCentre in the payload', async () => {
        mockFetch({ impact: { counts: { ...IMPACT.counts, upcomingBookings: 3 } } });
        renderDialog();
        const alert = await screen.findByText(/Outstanding items/);
        expect(alert.parentElement?.textContent).toMatch(/3 upcoming bookings/);
    });

    it('surfaces a 409 last-centre refusal from the server', async () => {
        mockFetch({ post: { ok: false, status: 409, body: { error: 'Cannot archive the last active centre' } } });
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await screen.findByText('Cannot archive the last active centre');
        expect(props.onArchived).not.toHaveBeenCalled();
    });

    it('blocks removal of the last active centre', async () => {
        mockFetch({ impact: { ...IMPACT, isLastActiveCentre: true } });
        renderDialog();
        await screen.findByText(/only active centre/);
        expect((screen.getByLabelText(/to confirm/i) as HTMLInputElement).disabled).toBe(true);
        expect((screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('does not render the deprecated reason input (F6)', async () => {
        mockFetch({});
        renderDialog();
        await screen.findByText('Children');
        expect(screen.queryByLabelText(/Reason/i)).toBeNull();
    });

    it('POSTs the trimmed confirmation name without any reason field, then calls onArchived', async () => {
        const fetchMock = mockFetch({});
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: ' Dagenham ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await waitFor(() => expect(props.onArchived).toHaveBeenCalledTimes(1));
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/archive'))!;
        expect(call[0]).toBe('/api/centres/c1/archive');
        expect((call[1] as RequestInit).method).toBe('POST');
        const payload = JSON.parse((call[1] as RequestInit).body as string);
        expect(payload).toEqual({ confirmName: 'Dagenham' });
        expect(payload).not.toHaveProperty('reason');
    });

    it('shows a server error in an alert and does not call onArchived', async () => {
        mockFetch({ post: { ok: false, status: 400, body: { error: 'Confirmation name does not match' } } });
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        const alert = await screen.findByText('Confirmation name does not match');
        expect(alert.getAttribute('role')).toBe('alert');
        expect(props.onArchived).not.toHaveBeenCalled();
    });

    it('shows an error and keeps removal disabled when the impact cannot be loaded', async () => {
        mockFetch({ impactOk: false });
        renderDialog();
        await screen.findByText(/Could not load what this centre contains/);
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        expect((screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('Escape closes and Tab wraps inside the dialog', async () => {
        mockFetch({});
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(props.onClose).toHaveBeenCalledTimes(1);

        const closeBtn = screen.getByRole('button', { name: 'Close dialog' });
        const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
        cancelBtn.focus();
        fireEvent.keyDown(document, { key: 'Tab' });
        expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
        closeBtn.focus();
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
        expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    });

    it('renders nothing when closed', () => {
        mockFetch({});
        renderDialog({ isOpen: false });
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('CentreDangerZone', () => {
    it('opens the dialog from a labelled danger button and navigates to the centres list after archive', async () => {
        mockFetch({});
        render(<CentreDangerZone centreId="c1" centreName="Dagenham" />);
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Remove centre/ }));
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: 'Dagenham' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/dashboard/centres'));
        expect(refreshMock).toHaveBeenCalled();
        expect(toastMock).toHaveBeenCalledWith('Centre removed', expect.stringContaining('Dagenham'), 'success');
    });
});

describe('ArchivedCentresList', () => {
    const rows = [{ id: 'a1', name: 'Lewisham', archivedAt: '2026-12-01T10:00:00.000Z' }];

    it('renders nothing when there are no archived centres', () => {
        const { container } = render(<ArchivedCentresList centres={[]} />);
        expect(container.firstChild).toBeNull();
    });

    it('lists archived centres with a uniquely labelled Restore button', () => {
        render(<ArchivedCentresList centres={rows} />);
        expect(screen.getByRole('heading', { name: /Archived centres/ })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Restore Lewisham' })).toBeTruthy();
        expect(screen.getByText(/Archived 1 Dec 2026/)).toBeTruthy();
    });

    it('opens a confirmation dialog disclosing what restore re-enables before calling POST /restore', () => {
        const fetchMock = mockFetch({});
        render(<ArchivedCentresList centres={rows} />);
        const trigger = screen.getByRole('button', { name: 'Restore Lewisham' });
        trigger.focus();
        fireEvent.click(trigger);

        expect(fetchMock).not.toHaveBeenCalled();
        const dialog = screen.getByRole('dialog');
        expect(dialog.getAttribute('aria-modal')).toBe('true');
        expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
        expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
        expect(dialog.contains(document.activeElement)).toBe(true);

        expect(dialog.textContent).toMatch(/staff and manager memberships/i);
        expect(dialog.textContent).toMatch(/public booking and registration portals/i);
        expect(dialog.textContent).toMatch(/scheduled billing, reminder and digest automation/i);
        expect(dialog.textContent).toMatch(/pending queued communications/i);
    });

    it('Cancel and Escape close the restore dialog without calling POST and restore focus', () => {
        const fetchMock = mockFetch({});
        render(<ArchivedCentresList centres={rows} />);
        const trigger = screen.getByRole('button', { name: 'Restore Lewisham' });
        trigger.focus();
        fireEvent.click(trigger);
        expect(screen.getByRole('dialog')).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(fetchMock).not.toHaveBeenCalled();

        fireEvent.click(trigger);
        expect(screen.getByRole('dialog')).toBeTruthy();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('restores via POST after confirmation, closes dialog, toasts and refreshes', async () => {
        const fetchMock = mockFetch({});
        render(<ArchivedCentresList centres={rows} />);
        fireEvent.click(screen.getByRole('button', { name: 'Restore Lewisham' }));
        expect(fetchMock).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
        await waitFor(() => expect(refreshMock).toHaveBeenCalled());
        expect(fetchMock).toHaveBeenCalledWith('/api/centres/a1/restore', { method: 'POST' });
        expect(toastMock).toHaveBeenCalledWith('Centre restored', expect.any(String), 'success');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('reports a failed restore as an alert and error toast without refreshing', async () => {
        mockFetch({ post: { ok: false, status: 403, body: { error: 'Forbidden' } } });
        render(<ArchivedCentresList centres={rows} />);
        fireEvent.click(screen.getByRole('button', { name: 'Restore Lewisham' }));
        fireEvent.click(screen.getByRole('button', { name: 'Confirm restore' }));
        await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Restore failed', 'Forbidden', 'error'));
        const alert = await screen.findByText('Forbidden');
        expect(alert.getAttribute('role')).toBe('alert');
        expect(refreshMock).not.toHaveBeenCalled();
    });
});

describe('InvoiceTable archived centre marker (F8)', () => {
    it('keeps historical invoices visible and marks archived centres', () => {
        render(
            <InvoiceTable
                isOwner
                invoices={[
                    {
                        id: 'inv-1',
                        invoiceNumber: 'INV-001',
                        amount: '50.00',
                        status: 'paid',
                        dueDate: '2026-11-01',
                        createdAt: '2026-10-01',
                        parent: { id: 'p1', firstName: 'Alex', lastName: 'Smith' },
                        child: null,
                        centre: { id: 'c1', name: 'Lewisham', archivedAt: '2026-12-01T10:00:00.000Z' },
                    } as never,
                ]}
            />
        );
        expect(screen.getByText('INV-001')).toBeTruthy();
        expect(screen.getByText('Lewisham (Archived)')).toBeTruthy();
    });
});
