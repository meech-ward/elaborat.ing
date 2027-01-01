import SwiftUI

struct SignIn: View {
  var methods: LibraryPage.Methods?
  let submit: (Request) async throws -> Void
  private enum Step { case welcome, email, check }
  enum Action: String {
    case email, code, passkey, google, github
    case local
    case password = "sign-in"
    case register = "sign-up"
  }
  @State private var step = Step.welcome
  @State private var email = ""
  @State private var code = ""
  struct Request: Equatable {
    let id = UUID()
    let action: Action
    let email: String
    let code: String

    var command: [String: Any] {
      switch action {
      case .local, .password, .register: ["action": action.rawValue]
      case .email: ["action": "authenticate", "method": action.rawValue, "email": email]
      case .code: ["action": "authenticate", "method": action.rawValue, "email": email, "code": code]
      default: ["action": "authenticate", "method": action.rawValue]
      }
    }
  }

  @State private var pending: Request?
  @State private var legacyAction: Action?

  private func start(_ action: Action) {
    guard pending == nil else { return }
    if methods == nil, action == .password || action == .register {
      legacyAction = action
      return
    }
    pending = Request(action: action, email: address, code: code.trimmingCharacters(in: .whitespacesAndNewlines))
  }
  @State private var problem: String?
  @FocusState private var activeField: Bool
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var size

  private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    GeometryReader { geometry in
      ScrollView {
        VStack(spacing: 18) {
          switch step {
          case .welcome: welcome
          case .email, .check: emailForm
          }
          if let problem {
            Text(problem).font(.callout).foregroundStyle(.red)
              .accessibilityLabel("Sign-in problem. " + problem)
          }
          if pending != nil { ProgressView() }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 398)
        .padding(24)
        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .disabled(pending != nil)
    .confirmationDialog(
      "This older workspace moves local projects into the next account that signs in.",
      isPresented: Binding(get: { legacyAction != nil }, set: { if !$0 { legacyAction = nil } }),
      titleVisibility: .visible,
      presenting: legacyAction
    ) { action in
      Button("Continue") { pending = Request(action: action, email: "", code: "") }
      Button("Cancel", role: .cancel) {}
    }
    .onDisappear { pending = nil }
    .task(id: pending?.id) {
      guard let request = pending else { return }
      defer { if pending == request { pending = nil } }
      problem = nil
      do {
        try Task.checkCancellation()
        try await submit(request)
        if request.action == .email, !Task.isCancelled {
          step = .check
          code = ""
          activeField = false
        }
      }
      catch {
        if !Task.isCancelled {
          problem = error.localizedDescription
          UIAccessibility.post(notification: .announcement, argument: problem)
        }
      }
    }
  }

  @ViewBuilder private var welcome: some View {
    if height != .compact, !size.isAccessibilitySize {
      ZStack {
        Image(systemName: "doc.text.fill")
          .font(.system(size: 68)).foregroundStyle(.teal.opacity(0.18))
          .rotationEffect(.degrees(-13)).offset(x: -33)
        Image(systemName: "point.3.connected.trianglepath.dotted")
          .font(.system(size: 41, weight: .medium)).foregroundStyle(.teal)
          .frame(width: 75, height: 75)
          .background(.background, in: RoundedRectangle(cornerRadius: 18))
          .shadow(color: .black.opacity(0.09), radius: 8, y: 3)
          .rotationEffect(.degrees(9)).offset(x: 16, y: 6)
        Image(systemName: "pencil.tip.crop.circle.fill")
          .font(.system(size: 33)).foregroundStyle(.teal).offset(x: 51, y: 36)
      }
      .frame(height: 122).accessibilityHidden(true)
    }
    VStack(spacing: 8) {
      (Text("elaborat") + Text(".ing").foregroundColor(.accentColor))
        .font(.largeTitle.bold()).accessibilityLabel("Elaborating").accessibilityAddTraits(.isHeader)
      Text("Notes, drawings and diagrams in one workspace.").foregroundStyle(.primary.opacity(0.75))
    }
    .padding(.bottom, 8)
    let passkey = methods?.passkeys == true
    if passkey {
      primary("Sign in with a passkey", symbol: "person.badge.key") { start(.passkey) }
    }
    if methods != nil {
      if passkey {
        Button {
          showEmail()
        } label: {
          Label("Continue with email", systemImage: "envelope").frame(maxWidth: .infinity, minHeight: 32)
        }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
      }
      else {
        primary("Continue with email", symbol: "envelope", action: showEmail)
      }
      if #available(iOS 17.4, *), let methods, !methods.providers.isEmpty {
        ViewThatFits(in: .horizontal) {
          HStack { providers(methods.providers) }.fixedSize(horizontal: true, vertical: false)
          VStack { providers(methods.providers) }
        }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.large)
      }
    }
    else {
      primary("Sign in", symbol: "person") { start(.password) }
    }
    VStack(spacing: 0) {
      if methods != nil { textAction("Use a password") { start(.password) }.font(.callout) }
      textAction("Create an account") { start(.register) }
    }
    Divider()
    VStack(spacing: 4) {
      textAction("Work on this device only") { start(.local) }
        .accessibilityIdentifier("Start writing")
      Text(
        methods == nil
          ? "Local work moves to your account when you sign in." : "No account. Your work stays on this device."
      ).font(.footnote).foregroundStyle(.primary.opacity(0.75))
    }
  }

  private func textAction(_ title: LocalizedStringKey, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).frame(minHeight: 44).contentShape(Rectangle())
    }
  }

  private func primary(_ name: String, symbol: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Label(name, systemImage: symbol).font(.headline).frame(maxWidth: .infinity, minHeight: 32)
    }
    .buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
  }

  @ViewBuilder private func providers(_ names: [String]) -> some View {
    if names.contains("google") {
      Button("Google") { start(.google) }.accessibilityLabel("Continue with Google")
    }
    if names.contains("github") {
      Button("GitHub") { start(.github) }.accessibilityLabel("Continue with GitHub")
    }
  }

  private func showEmail() {
    step = .email
    problem = nil
    activeField = true
  }

  @ViewBuilder private var emailForm: some View {
    let checking = step == .check
    Button {
      if checking {
        showEmail()
      }
      else {
        step = .welcome
        problem = nil
      }
    } label: {
      Image(systemName: "chevron.backward").frame(width: 44, height: 44)
    }.accessibilityLabel("Back").frame(maxWidth: .infinity, alignment: .leading)
    Text(checking ? "Check your email" : "Sign in with email").font(.title.bold()).accessibilityAddTraits(.isHeader)
    Text(
      checking
        ? "Open the link sent to \(address) on this device, or enter the code."
        : "We’ll send a one-time link to your inbox."
    ).foregroundStyle(.primary.opacity(0.75))
    if checking {
      TextField("Email code", text: $code).textContentType(.oneTimeCode).keyboardType(.numberPad)
        .textFieldStyle(.roundedBorder).focused($activeField)
      primary("Verify code", symbol: "checkmark") { start(.code) }.disabled(code.isEmpty)
      VStack(spacing: 0) {
        textAction("Send another link") { start(.email) }
        textAction("Use another address", action: showEmail)
      }
    }
    else {
      TextField("Email address", text: $email).keyboardType(.emailAddress).textContentType(.emailAddress)
        .textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder).focused(
          $activeField
        )
        .submitLabel(.send).onSubmit { if address.contains("@") { start(.email) } }
      primary("Send link", symbol: "arrow.right") { start(.email) }.disabled(!address.contains("@"))
    }
  }
}
