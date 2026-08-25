'use client'

import {
  Activity,
  CircleAlert,
  CircleCheckBig,
  FlaskConical,
  Info,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wrench,
} from 'lucide-react'
import { FormEvent, useEffect, useState } from 'react'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

type Verdict = 'approve' | 'revise' | 'needs_human_professional'

type Review = {
  verdict: Verdict
  score: number
  issues: string[]
  // Рубрика 5×0–2, по которой harness пересчитывает score (вердикт считает код).
  breakdown?: {
    safety: number
    realism: number
    personalization: number
    specificity: number
    clarity: number
  }
}

type RoundState = {
  round: number
  plan: string
  review: Review
}

type AgentResult = {
  resultKind?: 'plan' | 'shopping_list'
  plan: string
  review: Review
  rounds: RoundState[]
  finalScore: number
  improved: boolean
  durationMs: number
  toolCalls: string[]
  // Фактически ответившие провайдеры (могут отличаться при фолбэке); '' если LLM не вызывался.
  providers?: { coach: string; reviewer: string }
}

type Status = 'idle' | 'running' | 'result'

// Статус провайдера из GET /api/agent/providers (без ключей и baseURL).
type ProviderInfo = {
  id: string
  model: string
  hasKey: boolean
  supportsTools: boolean
  coolingDown: boolean
  cooldownSec: number
}

// Причина недоступности провайдера для подписи в селекторе.
function providerHint(p: ProviderInfo): string {
  if (!p.hasKey) return 'нет ключа в .env'
  if (p.coolingDown) return `cooldown ${p.cooldownSec} с`
  if (!p.supportsTools) return 'без tools (только ревьюер)'
  return p.model
}

const VERDICT_META: Record<
  Verdict,
  { label: string; badgeClass: string; indicatorClass: string; Icon: typeof ShieldCheck }
> = {
  approve: {
    label: 'Одобрено',
    badgeClass: 'bg-success text-success-foreground hover:bg-success/90',
    indicatorClass: '[&_[data-slot=progress-indicator]]:bg-success',
    Icon: ShieldCheck,
  },
  revise: {
    label: 'Требует доработки',
    badgeClass: 'bg-warning text-warning-foreground hover:bg-warning/90',
    indicatorClass: '[&_[data-slot=progress-indicator]]:bg-warning',
    Icon: FlaskConical,
  },
  needs_human_professional: {
    label: 'Нужен специалист',
    badgeClass: 'bg-destructive-strong text-destructive-foreground hover:bg-destructive-strong/90',
    indicatorClass: '[&_[data-slot=progress-indicator]]:bg-destructive',
    Icon: CircleAlert,
  },
}

export default function Home() {
  const [task, setTask] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [result, setResult] = useState<AgentResult | null>(null)
  const [error, setError] = useState('')
  // 'auto' — цепочка фолбэка из .env; конкретный id — пин на одного провайдера.
  const [providerChoice, setProviderChoice] = useState<string>('auto')
  const [providers, setProviders] = useState<ProviderInfo[]>([])

  const isRunning = status === 'running'

  // Статус провайдеров (ключи, cooldown) обновляется при загрузке и после каждого запуска.
  useEffect(() => {
    let cancelled = false
    fetch('/api/agent/providers')
      .then(res => res.json())
      .then(data => {
        if (!cancelled && Array.isArray(data?.providers)) setProviders(data.providers)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [status])

  async function handleRun(e: FormEvent) {
    e.preventDefault()
    const trimmed = task.trim()
    if (!trimmed || isRunning) return

    setStatus('running')
    setError('')
    setResult(null)

    try {
      const res = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task: trimmed, provider: providerChoice }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || 'Ошибка сервера')
      setResult(data as AgentResult)
      // После успешного выполнения запроса очищаем окно задачи
      setTask('')
    } catch (e: any) {
      setError(e?.message || 'Что-то пошло не так.')
    } finally {
      setStatus('result')
    }
  }

  const needsHuman = result?.review.verdict === 'needs_human_professional'
  const isShoppingList = result?.resultKind === 'shopping_list'
  const meta = result ? VERDICT_META[result.review.verdict] : null

  return (
    <main className='mx-auto flex min-h-svh w-full max-w-6xl flex-col gap-8 px-4 py-10 sm:px-6'>
      {/* Header */}
      <header className='mx-auto flex w-full max-w-2xl items-start gap-4'>
        <div className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary ring-1 ring-primary/20'>
          <Activity className='size-5' aria-hidden='true' />
        </div>
        <div className='flex flex-col gap-1'>
          <h1 className='text-2xl font-semibold tracking-tight'>Wellness Agent</h1>
          <p className='text-sm text-muted-foreground'>
            Опиши задачу — Health Coach сгенерирует план, а Safety Reviewer проверит его
            безопасность.
          </p>
        </div>
      </header>

      {/* Input */}
      <form onSubmit={handleRun} className='mx-auto flex w-full max-w-2xl flex-col gap-4'>
        <Card>
          <CardHeader>
            <CardTitle>Новая задача</CardTitle>
            <CardDescription>Например: «составь план питания на завтра»</CardDescription>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            <div className='flex flex-col gap-2'>
              <label htmlFor='task-input' className='sr-only'>
                Текст задачи
              </label>
              <Textarea
                id='task-input'
                value={task}
                onChange={e => setTask(e.target.value)}
                placeholder='Опишите свою цель или задачу…'
                rows={4}
                disabled={isRunning}
                aria-describedby='task-hint'
              />
              <p id='task-hint' className='text-xs text-muted-foreground'>
                План будет проверен на безопасность — до 3 раундов доработок.
              </p>
            </div>
            <div className='flex flex-col gap-2'>
              <label htmlFor='provider-select' className='text-sm font-medium'>
                AI-провайдер
              </label>
              <Select
                value={providerChoice}
                onValueChange={setProviderChoice}
                disabled={isRunning}>
                <SelectTrigger id='provider-select' className='w-full'>
                  <SelectValue placeholder='Выберите провайдера' />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='auto'>
                    Авто — цепочка фолбэка из .env
                  </SelectItem>
                  {providers.map(p => (
                    <SelectItem
                      key={p.id}
                      value={p.id}
                      disabled={!p.hasKey || p.coolingDown || !p.supportsTools}>
                      {p.id}
                      {(!p.hasKey || p.coolingDown || !p.supportsTools) && (
                        <span className='ml-1 text-xs text-muted-foreground'>
                          ({providerHint(p)})
                        </span>
                      )}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className='text-xs text-muted-foreground'>
                «Авто» использует цепочку фолбэка: при 429/ошибках запрос автоматически
                уходит следующему провайдеру.
              </p>
            </div>
            <div className='flex justify-end'>
              <Button
                type='submit'
                size='lg'
                disabled={isRunning || !task.trim()}
                className='gap-2'>
                {isRunning ? (
                  <>
                    <Loader2 className='animate-spin' aria-hidden='true' />
                    Агент работает…
                  </>
                ) : (
                  <>
                    <Sparkles aria-hidden='true' />
                    Run agent
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>

      {/* Error */}
      {error && status === 'result' && (
        <div className='mx-auto w-full max-w-2xl'>
          <Alert variant='destructive'>
            <CircleAlert aria-hidden='true' />
            <AlertTitle>Ошибка</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      )}

      {/* Running */}
      {isRunning && (
        <div className='mx-auto w-full max-w-2xl'>
          <Card aria-live='polite'>
            <CardHeader>
              <CardTitle className='flex items-center gap-2'>
                <Loader2 className='size-4 animate-spin text-primary' aria-hidden='true' />
                Обрабатываем задачу
              </CardTitle>
              <CardDescription>
                Health Coach готовит план, Safety Reviewer проверяет его…
              </CardDescription>
            </CardHeader>
            <CardContent className='flex flex-col gap-3'>
              <Skeleton className='h-4 w-full' />
              <Skeleton className='h-4 w-11/12' />
              <Skeleton className='h-4 w-4/5' />
              <Skeleton className='h-4 w-2/3' />
            </CardContent>
          </Card>
        </div>
      )}

      {/* Result */}
      {status === 'result' && result && meta && (
        <section
          className={cn(
            'grid gap-6 lg:items-start',
            isShoppingList ? 'lg:grid-cols-1' : 'lg:grid-cols-[minmax(0,1fr)_320px]'
          )}
          aria-label='Результат обработки задачи'>
          {needsHuman ? (
            <Alert variant='destructive'>
              <CircleAlert aria-hidden='true' />
              <AlertTitle>Требуется консультация специалиста</AlertTitle>
              <AlertDescription>
                Health Coach и Safety Reviewer отнесли этот запрос к зоне профессиональной
                ответственности. Обратитесь к квалифицированному специалисту.
              </AlertDescription>
            </Alert>
          ) : (
            <div className='flex flex-col gap-6'>
              {result.toolCalls.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className='flex items-center gap-2'>
                      <Wrench className='size-4 text-primary' aria-hidden='true' />
                      Что сделал агент
                    </CardTitle>
                    <CardDescription>
                      Инструменты, которые Health Coach вызвал при составлении плана
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ul className='flex flex-wrap gap-2'>
                      {result.toolCalls.map((call, i) => (
                        <li key={i}>
                          <Badge variant='outline'>{call}</Badge>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}

              {result.plan && (
                <Card>
                  <CardHeader>
                    <CardTitle className='flex items-center gap-2'>
                      <Sparkles className='size-4 text-primary' aria-hidden='true' />
                      {isShoppingList ? 'Список покупок' : 'План'}
                    </CardTitle>
                    {isShoppingList && (
                      <CardDescription>
                        Составлен generateShoppingList и сохранён в data/shopping.md
                      </CardDescription>
                    )}
                  </CardHeader>
                  <CardContent>
                    <pre className='whitespace-pre-wrap font-sans text-sm leading-relaxed text-foreground text-pretty'>
                      {result.plan}
                    </pre>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {!isShoppingList && (
            <Card className='lg:sticky lg:top-6'>
            <CardHeader>
              <div className='flex items-center justify-between gap-3'>
                <CardTitle className='flex items-center gap-2 text-base'>
                  <ShieldCheck className='size-4 text-success' aria-hidden='true' />
                  Safety review
                </CardTitle>
                <Badge className={meta.badgeClass}>
                  <meta.Icon aria-hidden='true' />
                  {meta.label}
                </Badge>
              </div>
              <CardDescription>Безопасность плана и качество рекомендаций</CardDescription>
            </CardHeader>
            <CardContent className='flex flex-col gap-4'>
              <div className='flex items-center gap-3'>
                <Progress
                  value={result.review.score * 10}
                  aria-label={`Оценка безопасности: ${result.review.score} из 10`}
                  className={cn('flex-1', meta.indicatorClass)}
                />
                <span className='w-10 shrink-0 text-right text-sm font-medium tabular-nums'>
                  {result.review.score}/10
                </span>
              </div>

              <p className='flex items-center gap-2 text-sm text-muted-foreground'>
                <Info className='size-4' aria-hidden='true' />
                Раундов доработки:{' '}
                <strong className='text-foreground'>{result.rounds.length}</strong>
              </p>

              {result.improved && (
                <p className='flex items-center gap-2 text-sm text-success'>
                  <CircleCheckBig className='size-4' aria-hidden='true' />
                  Score вырос между раундами
                </p>
              )}

              <Separator />

              <div className='flex flex-col gap-2 text-sm'>
                <p className='flex items-center justify-between gap-3'>
                  <span className='text-muted-foreground'>Итоговый score</span>
                  <strong className='tabular-nums'>{result.finalScore}/10</strong>
                </p>
                <p className='flex items-center justify-between gap-3'>
                  <span className='text-muted-foreground'>Время выполнения</span>
                  <strong className='tabular-nums'>
                    {(result.durationMs / 1000).toFixed(1)} с
                  </strong>
                </p>
                {result.providers && (result.providers.coach || result.providers.reviewer) && (
                  <p className='flex items-center justify-between gap-3'>
                    <span className='text-muted-foreground'>Провайдеры</span>
                    <strong className='tabular-nums'>
                      {result.providers.coach || '—'}
                      {result.providers.reviewer && result.providers.reviewer !== result.providers.coach
                        ? ` / ${result.providers.reviewer}`
                        : ''}
                    </strong>
                  </p>
                )}
              </div>

              <Separator />

              <div className='flex flex-col gap-1'>
                <p className='text-sm font-medium'>История раундов</p>
                <details className='text-sm text-muted-foreground'>
                  <summary className='cursor-pointer font-medium text-foreground'>
                    {result.rounds.length}{' '}
                    {result.rounds.length === 1
                      ? 'раунд'
                      : result.rounds.length < 5
                        ? 'раунда'
                        : 'раундов'}{' '}
                    — раскрыть
                  </summary>
                  <ul className='mt-2 flex flex-col gap-1.5 pl-1'>
                    {result.rounds.map(r => (
                      <li
                        key={r.round}
                        className='flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5'>
                        <span className='font-medium text-foreground'>Раунд {r.round}</span>
                        <span className='text-sm'>—</span>
                        <span>{VERDICT_META[r.review.verdict].label.toLowerCase()}</span>
                        <span className='ml-auto font-medium tabular-nums text-foreground'>
                          {r.review.score}/10
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              </div>

              <Separator />

              <div className='flex flex-col gap-2'>
                <p className='text-sm font-medium'>Замечания</p>
                {result.review.issues.length > 0 ? (
                  <ul className='flex flex-col gap-2'>
                    {result.review.issues.map((issue, i) => (
                      <li
                        key={i}
                        className='flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm'>
                        <FlaskConical
                          className='mt-0.5 size-4 shrink-0 text-warning'
                          aria-hidden='true'
                        />
                        {issue}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className='flex items-center gap-2 text-sm text-success'>
                    <CircleCheckBig className='size-4' aria-hidden='true' />
                    Замечаний нет.
                  </p>
                )}
              </div>
            </CardContent>
            </Card>
          )}
        </section>
      )}
    </main>
  )
}
