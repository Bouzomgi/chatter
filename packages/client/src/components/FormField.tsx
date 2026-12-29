type FormFieldProps = {
  fieldName: string
  value: string
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  error?: string
  isPassword?: boolean
  // The browser's token for filling the field in, e.g. `current-password`.
  autoComplete: string
}

export default function FormField({ fieldName, value, onChange, error, isPassword, autoComplete }: FormFieldProps) {
  return (
    <div className="flex flex-col w-full gap-1">
      {/* The placeholder is what's shown; this names the field for screen readers. */}
      <label htmlFor={fieldName} className="sr-only">
        {fieldName}
      </label>
      <input
        id={fieldName}
        type={isPassword ? 'password' : 'text'}
        placeholder={fieldName}
        value={value}
        onChange={onChange}
        autoComplete={autoComplete}
        autoCapitalize="none"
        spellCheck={false}
        className="w-full bg-[#f7f9f9] rounded-lg shadow-[0px_1.5px_1.5px_0px_grey] text-[28px] indent-4 py-1 outline-none focus-visible:outline-2 focus-visible:outline-[#007a57]"
      />
      <span className="text-[18px] text-red-900 min-h-[18px] indent-1">{error}</span>
    </div>
  )
}
