import type {ComponentProps} from 'react';

import {Label} from '@/components/ui/label';
import {cn} from '@/lib/utils';

function Field({className, ...props}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="field"
      className={cn('grid w-full gap-1.5', className)}
      {...props}
    />
  );
}

function FieldLabel({className, ...props}: ComponentProps<typeof Label>) {
  return <Label data-slot="field-label" className={className} {...props} />;
}

function FieldDescription({className, ...props}: ComponentProps<'p'>) {
  return (
    <p
      data-slot="field-description"
      className={cn('text-sm text-muted-ink', className)}
      {...props}
    />
  );
}

export {Field, FieldDescription, FieldLabel};
