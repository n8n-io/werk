import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"

import { usePickerBackStep } from "@/lib/use-back-steps"

/** The root of a select with a search box. Its other parts come from Base UI directly. */
function ComboboxRoot<Value, Multiple extends boolean | undefined = false>(
  props: ComboboxPrimitive.Root.Props<Value, Multiple> & { open?: never; defaultOpen?: never }
) {
  return <ComboboxPrimitive.Root {...props} {...usePickerBackStep(props.onOpenChange)} />
}

export { ComboboxRoot }
