require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'EffectUINative'
  s.version = package['version']
  s.summary = package['description']
  s.homepage = package['homepage']
  s.license = package['license']
  s.author = 'Effect'
  s.source = { :git => package['repository']['url'], :tag => s.version.to_s }
  s.swift_version = '5.0'
  s.ios.deployment_target = '15.1'
  s.osx.deployment_target = '14.0'
  # apple/ holds the native view host, which both platforms build.
  s.ios.source_files = ['ios/*.mm', 'apple/*.{mm,swift}']
  s.osx.source_files = ['macos/*.{mm,swift}', 'apple/*.{mm,swift}']
  s.ios.frameworks = ['UIKit', 'SwiftUI']
  s.osx.frameworks = ['AppKit', 'SwiftUI']
  install_modules_dependencies(s)
end
