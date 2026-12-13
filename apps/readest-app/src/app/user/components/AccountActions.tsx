import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '@/hooks/useTranslation';

interface DeleteConfirmationModalProps {
  title: string;
  message: string;
  children?: ReactNode;
  requireTypedConfirmation: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

const DeleteConfirmationModal: React.FC<DeleteConfirmationModalProps> = ({
  title,
  message,
  children,
  requireTypedConfirmation,
  onCancel,
  onConfirm,
}) => {
  const _ = useTranslation();
  const titleId = useId();
  const [confirmationText, setConfirmationText] = useState('');
  const canConfirm = !requireTypedConfirmation || confirmationText === 'DELETE';
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previousFocus = document.activeElement;
    const dialog = dialogRef.current;
    const firstControl = () => dialog?.querySelector<HTMLElement>('input, button');
    firstControl()?.focus();

    const containFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !dialog?.contains(event.target)) firstControl()?.focus();
    };
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('focusin', containFocus);
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      data-capture-blocking-overlay='true'
      className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4'
    >
      <div
        ref={dialogRef}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const controls = event.currentTarget.querySelectorAll<HTMLElement>(
            'input, button:not(:disabled)',
          );
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
        role='dialog'
        aria-modal='true'
        aria-labelledby={titleId}
        className='bg-base-100 eink-bordered max-h-full w-full max-w-md overflow-y-auto rounded-2xl p-6'
      >
        <h3 id={titleId} className='text-base-content mb-4 text-xl font-bold'>
          {title}
        </h3>
        {children}
        <p className='text-base-content/70 mb-6'>{message}</p>
        {requireTypedConfirmation && (
          <label className='mb-6 flex flex-col gap-2 text-sm'>
            {_('Type {{word}} to confirm', { word: 'DELETE' })}
            <input
              type='text'
              value={confirmationText}
              onChange={(event) => setConfirmationText(event.target.value)}
              autoComplete='off'
              autoCapitalize='off'
              spellCheck={false}
              dir='ltr'
              className='input eink-bordered w-full'
            />
          </label>
        )}
        <div className='flex flex-col gap-3 sm:flex-row'>
          <button
            onClick={onCancel}
            className='flex-1 rounded-lg bg-gray-300 px-4 py-2 font-medium text-gray-800 hover:bg-gray-400'
          >
            {_('Cancel')}
          </button>
          <button
            onClick={onConfirm}
            disabled={!canConfirm}
            className='eink-contrast flex-1 rounded-lg px-4 py-2 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 not-eink:bg-rose-600 not-eink:text-white not-eink:hover:bg-rose-700'
          >
            {_('Delete Permanently')}
          </button>
        </div>
      </div>
    </div>
  );
};

interface AccountActionsProps {
  userEmail: string;
  planName: string;
  onLogout: () => void;
  onResetPassword: () => void;
  onConfirmDelete: () => void;
  onConfirmDeleteAllBooks: () => void;
  onManageStorage?: () => void;
  onManageSharedLinks?: () => void;
  onManageSync?: () => void;
  /** Absent off the web, where WebAuthn cannot run. */
  onManagePasskeys?: () => void;
}

const AccountActions: React.FC<AccountActionsProps> = ({
  userEmail,
  planName,
  onLogout,
  onResetPassword,
  onConfirmDelete,
  onConfirmDeleteAllBooks,
  onManageStorage,
  onManageSharedLinks,
  onManageSync,
  onManagePasskeys,
}) => {
  const _ = useTranslation();
  const [pendingAction, setPendingAction] = useState<'account' | 'books' | null>(null);

  const confirmations = {
    account: {
      title: _('Delete Your Account?'),
      message: _(
        'This action cannot be undone. All your data in the cloud will be permanently deleted.',
      ),
      onConfirm: onConfirmDelete,
    },
    books: {
      title: _('Delete All Books?'),
      message: _(
        'This action cannot be undone. Every book will be removed from this device and from your Readest cloud library, along with reading progress, bookmarks, and annotations. Books you imported in place keep their original files, and books uploaded to cloud storage stay there until you remove them under Manage Storage. Other signed-in devices keep their own copies.',
      ),
      onConfirm: onConfirmDeleteAllBooks,
    },
  };
  const confirmation = pendingAction ? confirmations[pendingAction] : null;

  return (
    <>
      {confirmation && (
        <DeleteConfirmationModal
          key={`${pendingAction}:${userEmail}`}
          title={confirmation.title}
          message={confirmation.message}
          requireTypedConfirmation={pendingAction === 'account'}
          onCancel={() => setPendingAction(null)}
          onConfirm={async () => {
            await confirmation.onConfirm();
            setPendingAction(null);
          }}
        >
          {pendingAction === 'account' && (
            <div className='mb-4 flex flex-col gap-2 text-sm'>
              <p className='break-words font-semibold' dir='auto'>
                {userEmail}
              </p>
              <p>{planName}</p>
            </div>
          )}
        </DeleteConfirmationModal>
      )}
      <div className='flex flex-col gap-4 md:grid md:grid-cols-2 lg:grid-cols-3'>
        {onManageSync && (
          <button
            onClick={onManageSync}
            className='w-full rounded-lg bg-blue-100 px-6 py-3 font-medium text-blue-600 transition-colors hover:bg-blue-200 md:w-auto'
          >
            {_('Manage Sync')}
          </button>
        )}
        {onManageStorage && (
          <button
            onClick={onManageStorage}
            className='w-full rounded-lg bg-purple-100 px-6 py-3 font-medium text-purple-600 transition-colors hover:bg-purple-200 md:w-auto'
          >
            {_('Manage Storage')}
          </button>
        )}
        {onManageSharedLinks && (
          <button
            onClick={onManageSharedLinks}
            className='w-full rounded-lg bg-purple-100 px-6 py-3 font-medium text-purple-600 transition-colors hover:bg-purple-200 md:w-auto'
          >
            {_('Manage Shared Links')}
          </button>
        )}
        {onManagePasskeys && (
          <button
            onClick={onManagePasskeys}
            className='w-full rounded-lg bg-blue-100 px-6 py-3 font-medium text-blue-600 transition-colors hover:bg-blue-200 md:w-auto'
          >
            {_('Manage Passkeys')}
          </button>
        )}
        <button
          onClick={onResetPassword}
          className='w-full rounded-lg bg-gray-200 px-6 py-3 font-medium text-gray-800 transition-colors hover:bg-gray-300 md:w-auto'
        >
          {_('Change Password')}
        </button>
        <button
          onClick={onLogout}
          className='w-full rounded-lg bg-gray-200 px-6 py-3 font-medium text-gray-800 transition-colors hover:bg-gray-300 md:w-auto'
        >
          {_('Sign Out')}
        </button>
      </div>
      <div className='mt-8 flex flex-col gap-3 rounded-lg border border-red-200 p-4'>
        <h3 className='text-sm font-semibold text-red-600'>{_('Danger Zone')}</h3>
        <div className='flex flex-col gap-4 md:grid md:grid-cols-2 lg:grid-cols-3'>
          <button
            onClick={() => setPendingAction('books')}
            className='w-full rounded-lg bg-red-100 px-6 py-3 font-medium text-red-600 transition-colors hover:bg-red-200 md:w-auto'
          >
            {_('Delete All Books')}
          </button>
          <button
            onClick={() => setPendingAction('account')}
            className='w-full rounded-lg bg-red-100 px-6 py-3 font-medium text-red-600 transition-colors hover:bg-red-200 md:w-auto'
          >
            {_('Delete Account')}
          </button>
        </div>
      </div>
    </>
  );
};

export default AccountActions;
