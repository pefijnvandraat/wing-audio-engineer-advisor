using System.Reflection;
using System.Windows;
using WingAdvisorDesktop;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        var configure = typeof(MainWindow).GetMethod("ConfigureWindow", BindingFlags.Static | BindingFlags.NonPublic)
            ?? throw new Exception("Window configuration is unavailable.");
        var opener = new Window { Left = 1200, Top = 50 };
        var routing = new InspectorWindow();
        configure.Invoke(null, [routing, opener, "WingAdvisorPanel-123-inspector-routing%7Cdemo%7C1%7C"]);
        if (routing.WindowState != WindowState.Maximized || routing.Left != opener.Left || routing.Top != opener.Top)
            throw new Exception("Routing should open maximized on the opener's screen.");
        routing.WindowState = WindowState.Normal;
        if (routing.Width != 700 || routing.Height != 720)
            throw new Exception("Routing should retain its normal restore dimensions.");
        var properties = new InspectorWindow();
        configure.Invoke(null, [properties, opener, "WingAdvisorPanel-123-inspector-properties%7Cdemo%7C1%7C"]);
        if (properties.WindowState != WindowState.Normal || properties.Width != 700 || properties.Height != 720)
            throw new Exception("Other windows must retain their normal default.");
        var mixDetails = new InspectorWindow();
        configure.Invoke(null, [mixDetails, opener, "WingAdvisorPanel-123-3d-details"]);
        if (mixDetails.WindowState != WindowState.Normal || mixDetails.Width != 700 || mixDetails.Height != 720 ||
            mixDetails.ResizeMode != ResizeMode.CanResize)
            throw new Exception("3D channel details should open as a normal resizable window.");
        var snapshot = new InspectorWindow();
        configure.Invoke(null, [snapshot, opener, "WingAdvisorPanel-123-snapshot-panel"]);
        if (snapshot.WindowState != WindowState.Maximized)
            throw new Exception("The offline snapshot should open maximized.");
        var unrelated = new InspectorWindow();
        configure.Invoke(null, [unrelated, opener, "unrelated-inspector-routing%7Cdemo%7C1"]);
        if (unrelated.WindowState != WindowState.Normal)
            throw new Exception("Unrelated window names must not be maximized.");
        Console.WriteLine("Desktop window defaults passed without displaying a window.");
    }
}
