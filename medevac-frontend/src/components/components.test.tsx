import { render, screen, within } from '@testing-library/react'
import { useForm } from 'react-hook-form'
import { describe, expect, it } from 'vitest'
import { PriorityBadge, SeverityBadge, StatusBadge } from './Badges'
import { CaseHeader } from './CaseHeader'
import { DataTable } from './DataTable'
import { DeviceTodo } from './DeviceTodo'
import { FormGrid } from './FormGrid'
import { KvCard } from './KvCard'
import { SlaChips } from './SlaChips'
import { slaText } from './tokens'
import { WorkflowStepper } from './WorkflowStepper'
import { VitalMonitor, wave } from './VitalMonitor'

describe('badges (HANDOFF §3)', () => {
  it('uses the design labels and colour tokens', () => {
    render(
      <>
        <PriorityBadge priority="P1" />
        <PriorityBadge priority="P3" />
        <SeverityBadge severity="Kritis" />
        <StatusBadge status="Info Returned" />
        <StatusBadge status="In Progress" short />
      </>,
    )
    expect(screen.getByText('P1 Critical')).toHaveClass('bg-p1', 'text-p1-text')
    expect(screen.getByText('P3 Medium')).toHaveClass('bg-p3', 'text-p3-text')
    expect(screen.getByText('Kritis')).toHaveClass('bg-red-bg', 'text-red-text')
    expect(screen.getByText('Info Returned')).toHaveClass('bg-teal-bg', 'text-teal-text')
    expect(screen.getByText('In prog.')).toBeInTheDocument() // queue card short form
  })
})

describe('WorkflowStepper', () => {
  it('marks the current stage and says which ones are done', () => {
    render(<WorkflowStepper current="Clinical Decision" />)
    const steps = within(screen.getByRole('list', { name: 'Workflow' })).getAllByRole('listitem')
    expect(steps.map((s) => s.textContent)).toEqual([
      'Selesai: Assessment Masuk',
      'Selesai: Alarm Center Review',
      'Clinical Decision',
      'Evacuation Coordination',
      'Hospital Handover',
      'Closed',
    ])
    expect(steps[2]).toHaveAttribute('aria-current', 'step')
    expect(steps[2]).toHaveClass('bg-step-active')
    expect(steps[0]).toHaveClass('text-step-done')
    expect(steps[4]).toHaveClass('text-step-todo')
  })
})

describe('SLA chips', () => {
  it('reads like the prototype: left / breached / done', () => {
    expect(slaText({ key: 'Review', minutesLeft: 15, done: false })).toBe('Review: 15m left')
    expect(slaText({ key: 'Response', minutesLeft: -7, done: false })).toBe('Response: Breached 7m')
    expect(slaText({ key: 'Handover', minutesLeft: -3, done: true })).toBe('Handover: Selesai')
    render(<SlaChips items={[{ key: 'Response', minutesLeft: -7, done: false }, { key: 'Review', minutesLeft: 5, done: false }]} />)
    expect(screen.getByText('Response: Breached 7m')).toHaveClass('bg-red-bg')
    expect(screen.getByText('Review: 5m left')).toHaveClass('bg-sky-bg')
  })
})

describe('CaseHeader', () => {
  it('shows number, patient line, badges, SLA, stepper and the main action', () => {
    render(
      <CaseHeader
        caseNumber="MED-2026-000001"
        title="Agus Pratama"
        subtitle="Platform A · Trauma · Workflow Alarm Center Review"
        status="Assigned"
        priority="P2"
        severity="Observasi"
        workflow="Alarm Center Review"
        sla={[{ key: 'Review', minutesLeft: 12, done: false }]}
        meta="Doctor: —"
        action={<button type="button">Apply review decision</button>}
      />,
    )
    const h = screen.getByRole('region', { name: 'Case MED-2026-000001' })
    expect(within(h).getByText('EMERGENCY CASE')).toBeInTheDocument()
    expect(within(h).getByText('MED-2026-000001')).toHaveClass('font-mono')
    expect(within(h).getByRole('heading', { name: 'Agus Pratama' })).toBeInTheDocument()
    expect(within(h).getByText('P2 High')).toBeInTheDocument()
    expect(within(h).getByText('Review: 12m left')).toBeInTheDocument()
    expect(within(h).getByRole('list', { name: 'Workflow' })).toBeInTheDocument()
    expect(within(h).getByRole('button', { name: 'Apply review decision' })).toBeInTheDocument()
  })
})

describe('KvCard and DataTable', () => {
  it('KvCard shows a dash for empty values', () => {
    render(<KvCard title="Emergency Case Information" rows={[['Case Number', 'MED-2026-000001'], ['Assigned Doctor', '']]} />)
    expect(screen.getByRole('heading', { name: 'Emergency Case Information' })).toBeInTheDocument()
    expect(screen.getByText('Assigned Doctor').nextSibling).toHaveTextContent('—')
  })

  it('DataTable renders headers and rows, or the empty text', () => {
    const rows = [{ id: '1', user: 'Rina', notes: 'Claim' }]
    const cols = [
      { key: 'user', header: 'User', cell: (r: (typeof rows)[number]) => r.user },
      { key: 'notes', header: 'Notes', cell: (r: (typeof rows)[number]) => r.notes },
    ]
    const { rerender } = render(<DataTable caption="Work log" columns={cols} rows={rows} rowKey={(r) => r.id} />)
    expect(screen.getByRole('table', { name: 'Work log' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'User' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Claim' })).toBeInTheDocument()
    rerender(<DataTable caption="Work log" columns={cols} rows={[]} rowKey={(r) => r.id} />)
    expect(screen.getByText('Tidak ada data.')).toBeInTheDocument()
  })
})

describe('DeviceTodo', () => {
  it('is a visible TODO note, not a fake chart', () => {
    render(<DeviceTodo title="Live Patient Monitor" />)
    expect(screen.getByRole('note')).toHaveTextContent('TODO · Live Patient Monitor')
  })
})

describe('VitalMonitor', () => {
  it('flags vitals and draws ECG/PLETH/RESP from the snapshot', () => {
    render(<VitalMonitor vital={{ hr: '118', bp: '90/60', spo2: '93', rr: '26', temp: '36.8' }} ekg={['ST elevation']} />)
    expect(screen.getByText('Simulasi')).toBeInTheDocument()
    for (const l of ['ECG1', 'PLETH', 'RESP', 'CH10', 'CH20']) expect(screen.getByRole('img', { name: `Grafik ${l}` })).toBeInTheDocument()
    expect(screen.getAllByText('abnormal')).toHaveLength(4) // HR, PR 118 · SpO2 93 · RR 26
    expect(screen.getAllByText('no data').length).toBeGreaterThan(10) // T2, ST, ABP... not in the snapshot
    expect(wave('ECG', 60).every((y) => y >= 0 && y <= 1)).toBe(true)
  })

  it('shows no graph without HR', () => {
    render(<VitalMonitor vital={{}} />)
    expect(screen.queryByRole('img')).toBeNull()
  })
})

describe('FormGrid', () => {
  type F = { name: string; company: string; events: string }
  function Harness({ disabled }: { disabled?: boolean }) {
    const { register } = useForm<F>({ defaultValues: { name: '', company: '', events: '' } })
    return (
      <FormGrid<F>
        register={register}
        disabled={disabled}
        fields={[
          { name: 'name', label: 'Nama Karyawan' },
          { name: 'company', label: 'Company', kind: 'select', options: [{ value: 'PHM', label: 'PHM' }] },
          { name: 'events', label: 'Events', kind: 'textarea', wide: true },
        ]}
      />
    )
  }

  it('renders labelled input, select and textarea', () => {
    render(<Harness />)
    expect(screen.getByLabelText('Nama Karyawan')).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('Company').tagName).toBe('SELECT')
    expect(screen.getByLabelText('Events').tagName).toBe('TEXTAREA')
  })

  it('locks every field when the case is not editable', () => {
    render(<Harness disabled />)
    for (const l of ['Nama Karyawan', 'Company', 'Events']) expect(screen.getByLabelText(l)).toBeDisabled()
  })
})
