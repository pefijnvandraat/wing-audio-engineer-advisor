namespace WingAudioEngineerBridge.Audio;

public sealed class InterpolatedPeak
{
    private const int Taps = 48;
    private const int Phases = 4;
    private static readonly double[][] Coefficients = CreateCoefficients();
    private readonly double[] _history = new double[Taps];
    private int _position;
    private int _count;

    public double? Add(float sample)
    {
        if (!float.IsFinite(sample)) throw new ArgumentException("Samples must be finite.", nameof(sample));
        _history[_position] = sample;
        _position = (_position + 1) % Taps;
        _count = Math.Min(Taps, _count + 1);
        if (_count < Taps) return null;

        var maximum = 0d;
        foreach (var phase in Coefficients)
        {
            double value = 0;
            var index = _position == 0 ? Taps - 1 : _position - 1;
            for (var tap = 0; tap < Taps; tap++)
            {
                value += phase[tap] * _history[index];
                if (--index < 0) index = Taps - 1;
            }
            maximum = Math.Max(maximum, Math.Abs(value));
        }
        return maximum;
    }

    private static double[][] CreateCoefficients()
    {
        var phases = new double[Phases][];
        for (var phase = 0; phase < Phases; phase++)
        {
            phases[phase] = new double[Taps];
            double sum = 0;
            for (var tap = 0; tap < Taps; tap++)
            {
                var distance = tap - (Taps / 2 - 1) + (double)phase / Phases;
                var sinc = Math.Abs(distance) < 1e-12 ? 1 : Math.Sin(Math.PI * distance) / (Math.PI * distance);
                var window = Math.Abs(distance) >= Taps / 2d ? 0 :
                    0.42 + 0.5 * Math.Cos(Math.PI * distance / (Taps / 2d)) +
                    0.08 * Math.Cos(2 * Math.PI * distance / (Taps / 2d));
                phases[phase][tap] = sinc * window;
                sum += phases[phase][tap];
            }
            for (var tap = 0; tap < Taps; tap++) phases[phase][tap] /= sum;
        }
        return phases;
    }
}
