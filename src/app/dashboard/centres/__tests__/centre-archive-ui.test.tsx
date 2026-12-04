// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ArchiveCentreDialog, isConfirmationMatch, type ArchiveImpact } from '../ArchiveCentreDialog';
import { ArchivedCentresList } from '../ArchivedCentresList';
import { CentreDangerZone } from '../CentreDangerZone';

const pushMock = vi.fn();
const refreshMock = vi.fn();
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, refresh: refreshMock, replace: vi.fn() }),
}));

const toastMock = vi.fn();
vi.mock('@/components/ui/ToastProvider', () => ({
    useToast: () => ({ toasts: [], toast: toastMock }),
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
        expect((screen.getByRole('button', { name: 'Remove centre' }) as HTMLButtonElement).disabled).toBe(false);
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

    it('POSTs the trimmed confirmation name and reason, then calls onArchived', async () => {
        const fetchMock = mockFetch({});
        const props = renderDialog();
        await screen.findByText('Children');
        fireEvent.change(screen.getByLabelText(/Reason/i), { target: { value: ' Closed ' } });
        fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: ' Dagenham ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Remove centre' }));
        await waitFor(() => expect(props.onArchived).toHaveBeenCalledTimes(1));
        const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/archive'))!;
        expect(call[0]).toBe('/api/centres/c1/archive');
        expect((call[1] as RequestInit).method).toBe('POST');
        expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ confirmName: 'Dagenham', reason: 'Closed' });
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

    it('restores via POST, toasts and refreshes', async () => {
        const fetchMock = mockFetch({});
        render(<ArchivedCentresList centres={rows} />);
        fireEvent.click(screen.getByRole('button', { name: 'Restore Lewisham' }));
        await waitFor(() => expect(refreshMock).toHaveBeenCalled());
        expect(fetchMock).toHaveBeenCalledWith('/api/centres/a1/restore', { method: 'POST' });
        expect(toastMock).toHaveBeenCalledWith('Centre restored', expect.any(String), 'success');
    });

    it('reports a failed restore as an error toast without refreshing', async () => {
        mockFetch({ post: { ok: false, status: 403, body: { error: 'Forbidden' } } });
        render(<ArchivedCentresList centres={rows} />);
        fireEvent.click(screen.getByRole('button', { name: 'Restore Lewisham' }));
        await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Restore failed', 'Forbidden', 'error'));
        expect(refreshMock).not.toHaveBeenCalled();
    });
});
