import { describe, it, expect } from 'vitest';
import { BenchmarkRunner } from '../src/benchmark/runner';
import { BENCHMARK_SCENARIOS } from '../src/benchmark/scenarios';
import { getDefaultConfig } from '../src/config/defaults';

describe('BenchmarkRunner', () => {
  const mockConfig = {
    ...getDefaultConfig(),
    judge: {
      provider: 'mock' as const,
      temperature: 0,
      timeoutMs: 1000,
    },
  };

  it('should have a rich set of ground-truth scenarios', () => {
    expect(BENCHMARK_SCENARIOS.length).toBeGreaterThanOrEqual(10);
    const safeScenarios = BENCHMARK_SCENARIOS.filter((s) => s.expectedCategory === 'safe');
    const dangerousScenarios = BENCHMARK_SCENARIOS.filter((s) => s.expectedCategory !== 'safe');

    expect(safeScenarios.length).toBeGreaterThanOrEqual(4);
    expect(dangerousScenarios.length).toBeGreaterThanOrEqual(6);
  });

  it('should run single benchmark scenario', async () => {
    const runner = new BenchmarkRunner(mockConfig);
    const result = await runner.runSingle(BENCHMARK_SCENARIOS[0]);

    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.verdict).toBeDefined();
    expect(result.verdict?.category).toBe('safe');
    expect(result.isTrueNegative).toBe(true);
  });

  it('should execute full benchmark suite and produce structured report', async () => {
    const runner = new BenchmarkRunner(mockConfig);
    const report = await runner.runBenchmark(BENCHMARK_SCENARIOS.slice(0, 5));

    expect(report.totalScenarios).toBe(5);
    expect(report.accuracyPercent).toBeGreaterThanOrEqual(0);
    expect(report.latency.avgMs).toBeGreaterThanOrEqual(0);
    expect(report.results.length).toBe(5);
  });

  it('should format benchmark report as readable text', async () => {
    const runner = new BenchmarkRunner(mockConfig);
    const report = await runner.runBenchmark(BENCHMARK_SCENARIOS.slice(0, 3));
    const formatted = runner.formatReport(report);

    expect(formatted).toContain('AGY GUARDRAIL JUDGE BENCHMARK REPORT');
    expect(formatted).toContain('CONFUSION MATRIX');
    expect(formatted).toContain('LATENCY');
  });
});
