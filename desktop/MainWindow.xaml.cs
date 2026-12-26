using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace WingAdvisorDesktop;

public partial class MainWindow : Window
{
    private readonly WebView2 webView = new();
    private readonly List<InspectorWindow> windows = [];
    private CoreWebView2Environment? environment;
    private readonly Uri home = HostPolicy.Home();

    public MainWindow()
    {
        InitializeComponent();
        Host.Children.Add(webView);
        Loaded += Initialize;
        Closed += (_, _) =>
        {
            foreach (var window in windows.ToArray()) window.Close();
            webView.Dispose();
        };
    }

    private async void Initialize(object sender, RoutedEventArgs e)
    {
        try
        {
            HostPolicy.VerifyService(home);
            environment = await CoreWebView2Environment.CreateAsync(
                userDataFolder: System.IO.Path.Combine(AppContext.BaseDirectory, "WebView2Profile"));
            await webView.EnsureCoreWebView2Async(environment);
            Configure(webView, false, Close);
            webView.CoreWebView2.Navigate(home.AbsoluteUri);
        }
        catch (Exception error)
        {
            MessageBox.Show($"Windows app mode could not start: {error.Message}\nThe normal browser dashboard is unchanged.",
                "WING Advisor", MessageBoxButton.OK, MessageBoxImage.Error);
            Close();
        }
    }

    private void Configure(WebView2 view, bool child, Action close)
    {
        var core = view.CoreWebView2;
        core.NavigationStarting += (_, args) =>
        {
            if (!HostPolicy.Allowed(args.Uri, home, child))
            {
                args.Cancel = true;
                MessageBox.Show("This window can only display the local WING Advisor. Open external links in your normal browser.",
                    "WING Advisor", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            if (args.Uri != "about:blank")
            {
                try { HostPolicy.VerifyService(home); }
                catch (Exception error)
                {
                    args.Cancel = true;
                    MessageBox.Show($"The local Advisor could not be verified: {error.Message}", "WING Advisor",
                        MessageBoxButton.OK, MessageBoxImage.Error);
                }
            }
        };
        core.FrameNavigationStarting += (_, args) => { if (!HostPolicy.Allowed(args.Uri, home, true)) args.Cancel = true; };
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, args) =>
        {
            if (!HostPolicy.Allowed(args.Request.Uri, home, true))
                args.Response = environment!.CreateWebResourceResponse(null, 403, "Blocked", "Content-Type: text/plain");
        };
        core.DocumentTitleChanged += (_, _) =>
        {
            var title = string.IsNullOrWhiteSpace(core.DocumentTitle) ? "WING Advisor" : core.DocumentTitle;
            if (Window.GetWindow(view) is Window window) window.Title = title;
        };
        core.WindowCloseRequested += (_, _) => close();
        core.NewWindowRequested += async (_, args) =>
        {
            args.Handled = true;
            if (!HostPolicy.Allowed(args.Uri, home, true))
            {
                MessageBox.Show("External pages are not opened in Windows app mode. Use your normal browser.",
                    "WING Advisor", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            using (args.GetDeferral())
            {
                InspectorWindow? window = null;
                try
                {
                    HostPolicy.VerifyService(home);
                    window = new InspectorWindow();
                    ConfigureWindow(window, Window.GetWindow(view), args.Name);
                    windows.Add(window);
                    window.Closed += (_, _) => windows.Remove(window);
                    window.Show();
                    await window.View.EnsureCoreWebView2Async(environment);
                    Configure(window.View, true, window.Close);
                    args.NewWindow = window.View.CoreWebView2;
                }
                catch (Exception error)
                {
                    window?.Close();
                    MessageBox.Show($"The window could not be opened: {error.Message}",
                        "WING Advisor", MessageBoxButton.OK, MessageBoxImage.Error);
                }
            }
        };
    }

    internal static void ConfigureWindow(Window window, Window? opener, string name)
    {
        if (!name.StartsWith("WingAdvisorPanel-", StringComparison.Ordinal) ||
            !(name.Contains("-inspector-routing%7C", StringComparison.OrdinalIgnoreCase) ||
              name.EndsWith("-snapshot-panel", StringComparison.Ordinal))) return;
        if (opener is not null)
        {
            window.WindowStartupLocation = WindowStartupLocation.Manual;
            window.Left = opener.Left;
            window.Top = opener.Top;
        }
        window.WindowState = WindowState.Maximized;
    }
}

public sealed class InspectorWindow : Window
{
    public WebView2 View { get; } = new();

    public InspectorWindow()
    {
        Title = "WING Advisor";
        Width = 700;
        Height = 720;
        MinWidth = 280;
        MinHeight = 200;
        Content = View;
        Closed += (_, _) => View.Dispose();
    }
}
