import type {ComponentProps} from 'react';

import {cn} from '@/lib/utils';

/** A narrow, centred page that rises in, e.g. new project. `wide` is for tabbed pages such as settings. */
function Page({
  wide = false,
  onEscape,
  onKeyDown,
  className,
  ...props
}: ComponentProps<'div'> & {wide?: boolean; onEscape?: () => void}) {
  return (
    <div
      className={cn(
        'mx-auto max-w-[520px] origin-top px-6 pt-[12vh] pb-8 animate-[rise-in_300ms_var(--ease-out)] max-md:px-4 max-md:pt-4 max-md:pb-6',
        wide && 'max-w-[880px] pt-[8vh] max-md:pt-4',
        className,
      )}
      onKeyDown={
        onEscape || onKeyDown
          ? e => {
              onKeyDown?.(e);

              if (!e.defaultPrevented && e.key === 'Escape' && onEscape) {
                e.preventDefault();
                onEscape();
              }
            }
          : undefined
      }
      {...props}
    />
  );
}

function PageHeader({className, ...props}: ComponentProps<'div'>) {
  return (
    <div className={cn('mb-3 flex flex-col gap-2', className)} {...props} />
  );
}

function PageTitle({className, ...props}: ComponentProps<'h1'>) {
  return (
    <h1
      className={cn(
        'type-display text-ink [--text-display-size:30px]',
        className,
      )}
      {...props}
    />
  );
}

function PageDescription({className, ...props}: ComponentProps<'p'>) {
  return <p className={cn('text-muted-ink', className)} {...props} />;
}

/** The page's sections, stacked. */
function PageBody({className, ...props}: ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-4', className)} {...props} />;
}

/** Like PageBody, for pages (and dialogs) whose sections are one form. */
function PageForm({className, ...props}: ComponentProps<'form'>) {
  return <form className={cn('flex flex-col gap-4', className)} {...props} />;
}

function PageActions({className, ...props}: ComponentProps<'div'>) {
  return (
    <div className={cn('mt-2 flex justify-end gap-2', className)} {...props} />
  );
}

export {
  Page,
  PageActions,
  PageBody,
  PageDescription,
  PageForm,
  PageHeader,
  PageTitle,
};
